import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { UnexpectedError } from '../../../../core/classes/unexpected-error.js';
import { UniqueEntityId } from '../../../../core/classes/unique-entity-id.js';
import { OperationModel } from '../../../operation/infrastructure/models/operation.model.js';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import {
    CancellableCalendar,
    Calendar,
    RegularCalendar,
    SpecialCalendar,
} from '../../domain/calendar.domain.js';
import { resolveCalendarKind } from '../../domain/calendar-kind.js';
import type {
    CalendarDateRow,
    CalendarRule,
} from '../../domain/calendar-rule.js';
import { CalendarCancellationSourceModel } from '../models/calendar-cancellation-source.model.js';
import {
    CalendarDateModel,
    type CalendarDateExceptionType,
} from '../models/calendar-date.model.js';
import { CalendarParentModel } from '../models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../models/calendar-special-setting.model.js';
import { CalendarModel } from '../models/calendar.model.js';

interface FindOptions {
    /** calendars の行を `FOR UPDATE` で読む（呼び出し側のトランザクションの中で使う） */
    lock?: boolean;
}

function byValue(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * カレンダーの集約（calendars の 1 行と、calendar_dates・自分のサブテーブルの行）の読み書き。
 * どのメソッドも呼び出し側のトランザクションの manager で動く。自分ではトランザクションを開かない。
 */
@Injectable()
export class CalendarRepository {
    async findById(
        manager: EntityManager,
        id: string,
        options?: FindOptions,
    ): Promise<Calendar | null> {
        const [calendar] = await this.findManyByIds(manager, [id], options);
        return calendar ?? null;
    }

    async findManyByIds(
        manager: EntityManager,
        ids: string[],
        options?: FindOptions,
    ): Promise<Calendar[]> {
        if (ids.length === 0) {
            return [];
        }
        const calendarQb = manager
            .createQueryBuilder(CalendarModel, 'c')
            .where('c.id IN (:...ids)', { ids })
            .orderBy('c.id', 'ASC');
        if (options?.lock) {
            calendarQb.setLock('pessimistic_write');
        }
        const calendars = await calendarQb.getMany();
        if (calendars.length === 0) {
            return [];
        }
        const foundIds = calendars.map((c) => c.id);

        // 同じトランザクションの接続で同時に流さず、順に読む
        const dates = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .where('cd.calendarId IN (:...ids)', { ids: foundIds })
            .orderBy('cd.date', 'ASC')
            .getMany();
        const parents = await manager
            .createQueryBuilder(CalendarParentModel, 'cp')
            .where('cp.calendarId IN (:...ids)', { ids: foundIds })
            .getMany();
        const settings = await manager
            .createQueryBuilder(CalendarSpecialSettingModel, 'cs')
            .where('cs.calendarId IN (:...ids)', { ids: foundIds })
            .getMany();
        const sources = await manager
            .createQueryBuilder(CalendarCancellationSourceModel, 'cc')
            .where('cc.cancellableCalendarId IN (:...ids)', { ids: foundIds })
            .getMany();

        return calendars.map((model) => {
            const rows: CalendarDateRow[] = dates
                .filter((d) => d.calendarId === model.id)
                .map((d) => ({ date: d.date, exceptionType: d.exceptionType }))
                .sort((a, b) => byValue(a.date, b.date));
            const parentIds = parents
                .filter((p) => p.calendarId === model.id)
                .map((p) => p.parentCalendarId)
                .sort(byValue);
            const setting = settings.find((s) => s.calendarId === model.id);
            const sourceIds = sources
                .filter((s) => s.cancellableCalendarId === model.id)
                .map((s) => s.specialCalendarId)
                .sort(byValue);
            const base = {
                serviceId: model.serviceId,
                calendarName: model.calendarName,
                rule: this.toRule(model),
                rows,
            };
            const id = new UniqueEntityId(model.id);
            const kind = resolveCalendarKind({
                hasSpecialSetting: setting !== undefined,
                parentCount: parentIds.length,
            });
            if (kind === 'special' && parentIds.length === 0) {
                throw new UnexpectedError('臨時のカレンダーに親がありません', {
                    calendarId: model.id,
                });
            }
            if (kind === 'cancellable' && parentIds.length !== 1) {
                throw new UnexpectedError(
                    '運休日つきのカレンダーの親が 1 つではありません',
                    { calendarId: model.id, parentIds },
                );
            }
            if (kind === 'special' && setting) {
                return SpecialCalendar.reconstruct(
                    {
                        ...base,
                        parentIds,
                        operationMode: setting.operationMode,
                        operatingDates: rows
                            .filter((r) => r.exceptionType === 1)
                            .map((r) => r.date),
                    },
                    id,
                );
            }
            if (kind === 'cancellable') {
                return CancellableCalendar.reconstruct(
                    {
                        ...base,
                        parentId: parentIds[0],
                        sourceSpecialIds: sourceIds,
                    },
                    id,
                );
            }
            return RegularCalendar.reconstruct(base, id);
        });
    }

    /**
     * 定期のカレンダー（親も special の設定も持たないもの）を、ロックなしで全部読む。
     * 改正の口が今の組と前の組を決めるために使う。臨時と運休日つきは NOT EXISTS で除く
     */
    async findRegulars(manager: EntityManager): Promise<RegularCalendar[]> {
        const rows = await manager
            .createQueryBuilder(CalendarModel, 'c')
            .select('c.id')
            .where(
                'NOT EXISTS (SELECT 1 FROM calendar_parents cp WHERE cp.calendar_id = c.id)',
            )
            .andWhere(
                'NOT EXISTS (SELECT 1 FROM calendar_special_settings cs WHERE cs.calendar_id = c.id)',
            )
            .orderBy('c.id', 'ASC')
            .getMany();
        const calendars = await this.findManyByIds(
            manager,
            rows.map((r) => r.id),
        );
        return calendars.filter(
            (c): c is RegularCalendar => c instanceof RegularCalendar,
        );
    }

    /** その定期を親に持つ臨時と運休日つき */
    async findChildren(
        manager: EntityManager,
        regularId: string,
    ): Promise<{
        specials: SpecialCalendar[];
        cancellables: CancellableCalendar[];
    }> {
        const links = await manager
            .createQueryBuilder(CalendarParentModel, 'cp')
            .where('cp.parentCalendarId = :regularId', { regularId })
            .getMany();
        const children = await this.findManyByIds(
            manager,
            links.map((l) => l.calendarId),
        );
        return {
            specials: children.filter(
                (c): c is SpecialCalendar => c instanceof SpecialCalendar,
            ),
            cancellables: children.filter(
                (c): c is CancellableCalendar =>
                    c instanceof CancellableCalendar,
            ),
        };
    }

    /** 指定した日のどれかに type1 を持つ臨時 */
    async findSpecialsActiveOn(
        manager: EntityManager,
        dates: string[],
    ): Promise<SpecialCalendar[]> {
        if (dates.length === 0) {
            return [];
        }
        const added = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .innerJoin(
                CalendarSpecialSettingModel,
                'cs',
                'cs.calendarId = cd.calendarId',
            )
            .where('cd.date IN (:...dates)', { dates })
            .andWhere('cd.exceptionType = :type', { type: 1 })
            .getMany();
        const ids = [...new Set(added.map((d) => d.calendarId))];
        const calendars = await this.findManyByIds(manager, ids);
        return calendars.filter(
            (c): c is SpecialCalendar => c instanceof SpecialCalendar,
        );
    }

    /** カレンダーごとの運用番号（operations.operation_number） */
    async findOperationNumbers(
        manager: EntityManager,
        calendarIds: string[],
    ): Promise<Map<string, string[]>> {
        const result = new Map<string, string[]>();
        if (calendarIds.length === 0) {
            return result;
        }
        const operations = await manager
            .createQueryBuilder(OperationModel, 'o')
            .where('o.calendarId IN (:...calendarIds)', { calendarIds })
            .orderBy('o.operationNumber', 'ASC')
            .getMany();
        for (const op of operations) {
            const list = result.get(op.calendarId) ?? [];
            list.push(op.operationNumber);
            result.set(op.calendarId, list);
        }
        return result;
    }

    async countUsage(
        manager: EntityManager,
        calendarId: string,
    ): Promise<{ tripCount: number }> {
        const tripCount = await manager
            .createQueryBuilder(TripModel, 't')
            .where('t.calendarId = :calendarId', { calendarId })
            .getCount();
        return { tripCount };
    }

    /**
     * 無ければ作り、あれば calendars の行を直す。
     * calendar_dates とサブテーブルは、DB の今の行と比べて足し・消す（残る行の id は変えない）
     */
    async save(manager: EntityManager, calendar: Calendar): Promise<void> {
        const id = calendar.id.value;
        const { props } = calendar;
        if (props.rule.startDate === null) {
            throw new UnexpectedError('カレンダーの開始日が空です', {
                calendarId: id,
            });
        }
        const columns = {
            serviceId: props.serviceId,
            calendarName: props.calendarName,
            sunday: props.rule.sunday,
            monday: props.rule.monday,
            tuesday: props.rule.tuesday,
            wednesday: props.rule.wednesday,
            thursday: props.rule.thursday,
            friday: props.rule.friday,
            saturday: props.rule.saturday,
            startDate: props.rule.startDate,
            endDate: props.rule.endDate,
        };
        const existing = await manager
            .createQueryBuilder(CalendarModel, 'c')
            .where('c.id = :id', { id })
            .getOne();
        if (existing) {
            await manager
                .createQueryBuilder()
                .update(CalendarModel)
                .set(columns)
                .where('id = :id', { id })
                .execute();
        } else {
            await manager
                .createQueryBuilder()
                .insert()
                .into(CalendarModel)
                .values({ id, ...columns })
                .execute();
        }

        await this.syncDates(manager, id, props.rows);

        let parentIds: string[] = [];
        let sourceIds: string[] = [];
        let setting: CalendarSpecialSettingModel['operationMode'] | null = null;
        if (calendar instanceof SpecialCalendar) {
            parentIds = calendar.props.parentIds;
            setting = calendar.props.operationMode;
        } else if (calendar instanceof CancellableCalendar) {
            parentIds = [calendar.props.parentId];
            sourceIds = calendar.props.sourceSpecialIds;
        }
        await this.syncParents(manager, id, parentIds);
        await this.syncSetting(manager, id, setting);
        await this.syncSources(manager, id, sourceIds);
    }

    /** 子の行（calendar_dates・自分のサブテーブル）を先に消してから calendars の行を消す */
    async delete(manager: EntityManager, calendar: Calendar): Promise<void> {
        const id = calendar.id.value;
        await manager
            .createQueryBuilder()
            .delete()
            .from(CalendarDateModel)
            .where('calendar_id = :id', { id })
            .execute();
        await manager
            .createQueryBuilder()
            .delete()
            .from(CalendarCancellationSourceModel)
            .where('cancellable_calendar_id = :id', { id })
            .execute();
        await manager
            .createQueryBuilder()
            .delete()
            .from(CalendarSpecialSettingModel)
            .where('calendar_id = :id', { id })
            .execute();
        await manager
            .createQueryBuilder()
            .delete()
            .from(CalendarParentModel)
            .where('calendar_id = :id', { id })
            .execute();
        await manager
            .createQueryBuilder()
            .delete()
            .from(CalendarModel)
            .where('id = :id', { id })
            .execute();
    }

    private toRule(model: CalendarModel): CalendarRule {
        return {
            sunday: model.sunday,
            monday: model.monday,
            tuesday: model.tuesday,
            wednesday: model.wednesday,
            thursday: model.thursday,
            friday: model.friday,
            saturday: model.saturday,
            startDate: model.startDate,
            endDate: model.endDate,
        };
    }

    private async syncDates(
        manager: EntityManager,
        calendarId: string,
        rows: readonly CalendarDateRow[],
    ): Promise<void> {
        const existing = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .where('cd.calendarId = :calendarId', { calendarId })
            .getMany();
        const desired = new Map(rows.map((r) => [r.date, r.exceptionType]));
        const current = new Map(existing.map((e) => [e.date, e]));

        const removeIds = existing
            .filter((e) => !desired.has(e.date))
            .map((e) => e.id);
        await this.deleteByIds(manager, CalendarDateModel, removeIds);

        for (const e of existing) {
            const type = desired.get(e.date);
            if (type !== undefined && type !== e.exceptionType) {
                await manager
                    .createQueryBuilder()
                    .update(CalendarDateModel)
                    .set({ exceptionType: type as CalendarDateExceptionType })
                    .where('id = :id', { id: e.id })
                    .execute();
            }
        }

        const toAdd = rows.filter((r) => !current.has(r.date));
        if (toAdd.length > 0) {
            await manager
                .createQueryBuilder()
                .insert()
                .into(CalendarDateModel)
                .values(
                    toAdd.map((r) => ({
                        calendarId,
                        date: r.date,
                        exceptionType: r.exceptionType,
                    })),
                )
                .execute();
        }
    }

    private async syncParents(
        manager: EntityManager,
        calendarId: string,
        parentIds: readonly string[],
    ): Promise<void> {
        const existing = await manager
            .createQueryBuilder(CalendarParentModel, 'cp')
            .where('cp.calendarId = :calendarId', { calendarId })
            .getMany();
        const wanted = new Set(parentIds);
        const have = new Set(existing.map((e) => e.parentCalendarId));
        await this.deleteByIds(
            manager,
            CalendarParentModel,
            existing
                .filter((e) => !wanted.has(e.parentCalendarId))
                .map((e) => e.id),
        );
        const toAdd = parentIds.filter((p) => !have.has(p));
        if (toAdd.length > 0) {
            await manager
                .createQueryBuilder()
                .insert()
                .into(CalendarParentModel)
                .values(
                    toAdd.map((parentCalendarId) => ({
                        calendarId,
                        parentCalendarId,
                    })),
                )
                .execute();
        }
    }

    private async syncSetting(
        manager: EntityManager,
        calendarId: string,
        operationMode: CalendarSpecialSettingModel['operationMode'] | null,
    ): Promise<void> {
        const existing = await manager
            .createQueryBuilder(CalendarSpecialSettingModel, 'cs')
            .where('cs.calendarId = :calendarId', { calendarId })
            .getOne();
        if (operationMode === null) {
            if (existing) {
                await this.deleteByIds(manager, CalendarSpecialSettingModel, [
                    existing.id,
                ]);
            }
            return;
        }
        if (!existing) {
            await manager
                .createQueryBuilder()
                .insert()
                .into(CalendarSpecialSettingModel)
                .values({ calendarId, operationMode })
                .execute();
        } else if (existing.operationMode !== operationMode) {
            await manager
                .createQueryBuilder()
                .update(CalendarSpecialSettingModel)
                .set({ operationMode })
                .where('id = :id', { id: existing.id })
                .execute();
        }
    }

    private async syncSources(
        manager: EntityManager,
        cancellableCalendarId: string,
        specialIds: readonly string[],
    ): Promise<void> {
        const existing = await manager
            .createQueryBuilder(CalendarCancellationSourceModel, 'cc')
            .where('cc.cancellableCalendarId = :cancellableCalendarId', {
                cancellableCalendarId,
            })
            .getMany();
        const wanted = new Set(specialIds);
        const have = new Set(existing.map((e) => e.specialCalendarId));
        await this.deleteByIds(
            manager,
            CalendarCancellationSourceModel,
            existing
                .filter((e) => !wanted.has(e.specialCalendarId))
                .map((e) => e.id),
        );
        const toAdd = specialIds.filter((s) => !have.has(s));
        if (toAdd.length > 0) {
            await manager
                .createQueryBuilder()
                .insert()
                .into(CalendarCancellationSourceModel)
                .values(
                    toAdd.map((specialCalendarId) => ({
                        cancellableCalendarId,
                        specialCalendarId,
                    })),
                )
                .execute();
        }
    }

    private async deleteByIds(
        manager: EntityManager,
        model:
            | typeof CalendarDateModel
            | typeof CalendarParentModel
            | typeof CalendarSpecialSettingModel
            | typeof CalendarCancellationSourceModel,
        ids: string[],
    ): Promise<void> {
        if (ids.length === 0) {
            return;
        }
        await manager
            .createQueryBuilder()
            .delete()
            .from(model)
            .where('id IN (:...ids)', { ids })
            .execute();
    }
}
