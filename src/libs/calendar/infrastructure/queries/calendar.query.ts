import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import dayjs from 'dayjs';
import { getDayOfWeek } from '../../../../core/utils/day-of-week.js';
import {
    Repository,
    type EntityManager,
    type SelectQueryBuilder,
} from 'typeorm';
import { dayPatternOf, type DayPattern } from '../../domain/calendar-rule.js';
import type {
    HolidaySourceCalendar,
    HolidaySourceRow,
} from '../../domain/holiday-alignment.js';
import { RegularTimetableDto } from '../../usecase/dtos/regular-timetable.dto.js';
import { CalendarDetailsDto } from '../../usecase/dtos/calendar-details.dto.js';
import {
    CalendarDtoBuilder,
    CalendarsDtoBuilder,
} from '../builders/calendar.dto.builder.js';
import { CalendarDateModel } from '../models/calendar-date.model.js';
import { CalendarModel } from '../models/calendar.model.js';
import { CalendarCancellationSourceModel } from '../models/calendar-cancellation-source.model.js';
import { CalendarParentModel } from '../models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../models/calendar-special-setting.model.js';
import { ActiveCalendarDto } from '../../usecase/dtos/active-calendar.dto.js';
import type { SpecialDaySource } from '../../domain/special-day.js';
import {
    resolveCalendarKind,
    type CalendarKind,
} from '../../domain/calendar-kind.js';
import {
    resolveActiveCalendarIds,
    resolveCalendarIdBySpecificDate,
} from './resolve-calendar-id-by-specific-date.js';

@Injectable()
export class CalendarQuery {
    constructor(
        @InjectRepository(CalendarModel)
        private readonly calendarRepository: Repository<CalendarModel>,
        @InjectRepository(CalendarDateModel)
        private readonly calendarDateRepository: Repository<CalendarDateModel>,
        @InjectRepository(CalendarParentModel)
        private readonly calendarParentRepository: Repository<CalendarParentModel>,
        @InjectRepository(CalendarSpecialSettingModel)
        private readonly calendarSpecialSettingRepository: Repository<CalendarSpecialSettingModel>,
        @InjectRepository(CalendarCancellationSourceModel)
        private readonly calendarCancellationSourceRepository: Repository<CalendarCancellationSourceModel>,
    ) {}

    async findOneById(params: {
        id: string;
    }): Promise<CalendarDetailsDto | null> {
        const { id } = params;

        const model = await this.calendarRepository
            .createQueryBuilder('calendar')
            .select('calendar')
            .where('calendar.id = :id', { id })
            .getOne();

        if (!model) {
            return null;
        }

        return CalendarDtoBuilder.buildFromModel(model);
    }

    /** 渡したカレンダーのうち、臨時の設定を持つもの（臨時ダイヤ）の id。書き込みのトランザクションの中で読むときは manager を渡す */
    async findSpecialCalendarIds(
        params: { ids: string[] },
        manager?: EntityManager,
    ): Promise<string[]> {
        const { ids } = params;
        if (ids.length === 0) return [];
        const rows = await (
            manager?.getRepository(CalendarSpecialSettingModel) ??
            this.calendarSpecialSettingRepository
        )
            .createQueryBuilder('setting')
            .select('setting.calendarId', 'calendarId')
            .where('setting.calendar_id IN (:...ids)', { ids })
            .getRawMany<{ calendarId: string }>();
        return rows.map((row) => row.calendarId);
    }

    /** 1 件のカレンダーの種類。臨時の設定があれば special、親だけなら cancellable */
    async findKindById(params: { id: string }): Promise<CalendarKind> {
        const { id } = params;
        const setting = await this.calendarSpecialSettingRepository
            .createQueryBuilder('setting')
            .where('setting.calendar_id = :id', { id })
            .getCount();
        const parentCount = await this.calendarParentRepository
            .createQueryBuilder('parent')
            .where('parent.calendar_id = :id', { id })
            .getCount();
        return resolveCalendarKind({
            hasSpecialSetting: setting > 0,
            parentCount,
        });
    }

    /**
     * 臨時ダイヤ S の種類・親・運用の持ち方・S が運休させる運休日つきのダイヤを 1 回で読む。
     * 臨時でなくても返す。カレンダーが無ければ、設定も親も無いので kind は regular になる。
     * 書き込みのトランザクションの中で読むときは manager を渡す
     */
    async findOneSpecialDaySource(
        params: { id: string },
        manager?: EntityManager,
    ): Promise<SpecialDaySource> {
        const { id } = params;
        const parentRepository =
            manager?.getRepository(CalendarParentModel) ??
            this.calendarParentRepository;
        const settingRepository =
            manager?.getRepository(CalendarSpecialSettingModel) ??
            this.calendarSpecialSettingRepository;
        const cancellationRepository =
            manager?.getRepository(CalendarCancellationSourceModel) ??
            this.calendarCancellationSourceRepository;

        // 接続は 1 本なので並べても速くならず、トランザクションの中では pg が同時の問い合わせを許さなくなる
        const parents = await parentRepository
            .createQueryBuilder('parent')
            .select('parent')
            .where('parent.calendar_id = :id', { id })
            .orderBy('parent.parent_calendar_id', 'ASC')
            .getMany();
        const setting = await settingRepository
            .createQueryBuilder('setting')
            .select('setting')
            .where('setting.calendar_id = :id', { id })
            .getOne();
        const cancellations = await cancellationRepository
            .createQueryBuilder('source')
            .select('source')
            .where('source.special_calendar_id = :id', { id })
            .orderBy('source.cancellable_calendar_id', 'ASC')
            .getMany();

        return {
            id,
            kind: resolveCalendarKind({
                hasSpecialSetting: setting !== null,
                parentCount: parents.length,
            }),
            parentCalendarIds: parents
                .map((row) => row.parentCalendarId)
                .sort(),
            operationMode: setting?.operationMode ?? null,
            cancelledCalendarIds: cancellations
                .map((row) => row.cancellableCalendarId)
                .sort(),
        };
    }

    async findManyByServiceName(params: {
        serviceName?: string;
    }): Promise<CalendarDetailsDto[]> {
        const { serviceName } = params;

        let qb = this.calendarRepository
            .createQueryBuilder('calendar')
            .select('calendar')
            .innerJoin('calendar.service', 'service')
            .where((qb) => this.notExistsSubQuery(qb, CalendarParentModel))
            .andWhere((qb) =>
                this.notExistsSubQuery(qb, CalendarSpecialSettingModel),
            )
            .orderBy('calendar.startDate', 'ASC')
            .addOrderBy('calendar.monday', 'DESC');

        if (serviceName) {
            qb = qb.andWhere('service.service_name = :serviceName', {
                serviceName,
            });
        }

        const models = await qb.getMany();
        return CalendarsDtoBuilder.buildFromModel(models);
    }

    /**
     * 定期ダイヤの一覧（臨時・運休日つきは含まない）。並びは findManyByServiceName と同じ。
     * 運用の数・列車の数・子（臨時と運休日つき）の id を足す
     */
    async findManyRegular(): Promise<RegularTimetableDto[]> {
        const models = await this.calendarRepository
            .createQueryBuilder('calendar')
            .select('calendar')
            .where((qb) => this.notExistsSubQuery(qb, CalendarParentModel))
            .andWhere((qb) =>
                this.notExistsSubQuery(qb, CalendarSpecialSettingModel),
            )
            .orderBy('calendar.startDate', 'ASC')
            .addOrderBy('calendar.monday', 'DESC')
            .addOrderBy('calendar.id', 'ASC')
            .getMany();
        if (models.length === 0) {
            return [];
        }
        const ids = models.map((m) => m.id);

        const [operationRows, tripRows, childRows] = await Promise.all([
            this.calendarRepository.manager
                .createQueryBuilder()
                .select('o.calendar_id', 'id')
                .addSelect('count(*)', 'n')
                .from('operations', 'o')
                .where('o.calendar_id IN (:...ids)', { ids })
                .groupBy('o.calendar_id')
                .getRawMany<{ id: string; n: string }>(),
            this.calendarRepository.manager
                .createQueryBuilder()
                .select('t.calendar_id', 'id')
                .addSelect('count(*)', 'n')
                .from('trips', 't')
                .where('t.calendar_id IN (:...ids)', { ids })
                .groupBy('t.calendar_id')
                .getRawMany<{ id: string; n: string }>(),
            this.calendarParentRepository
                .createQueryBuilder('parent')
                .select('parent.parent_calendar_id', 'parentId')
                .addSelect('parent.calendar_id', 'id')
                .where('parent.parent_calendar_id IN (:...ids)', { ids })
                .getRawMany<{ parentId: string; id: string }>(),
        ]);

        const operations = new Map(
            operationRows.map((r) => [r.id, Number(r.n)]),
        );
        const trips = new Map(tripRows.map((r) => [r.id, Number(r.n)]));
        const children = new Map<string, string[]>();
        for (const r of childRows) {
            const list = children.get(r.parentId) ?? [];
            list.push(r.id);
            children.set(r.parentId, list);
        }

        return models.map((model) => {
            const dto = CalendarDtoBuilder.buildFromModel(model);
            return Object.assign(dto, {
                dayPattern: dayPatternOf(model),
                operationCount: operations.get(model.id) ?? 0,
                tripCount: trips.get(model.id) ?? 0,
                childCalendarIds: [...(children.get(model.id) ?? [])].sort(),
            });
        });
    }

    /**
     * 改正の前後を選ぶための定期ダイヤ（親が無く、臨時の設定も無い）。calendars だけを読む。
     * 書き込みのトランザクションの中では接続が 1 本なので、manager を渡して同じ接続で読む
     */
    async findRegularsForRevision(manager?: EntityManager): Promise<
        {
            id: string;
            dayPattern: DayPattern;
            startDate: string | null;
        }[]
    > {
        const repository = manager
            ? manager.getRepository(CalendarModel)
            : this.calendarRepository;
        const models = await repository
            .createQueryBuilder('calendar')
            .select('calendar')
            .where((qb) => this.notExistsSubQuery(qb, CalendarParentModel))
            .andWhere((qb) =>
                this.notExistsSubQuery(qb, CalendarSpecialSettingModel),
            )
            .orderBy('calendar.startDate', 'ASC')
            .addOrderBy('calendar.id', 'ASC')
            .getMany();
        return models.map((model) => ({
            id: model.id,
            dayPattern: dayPatternOf(model),
            startDate: model.startDate ?? null,
        }));
    }

    /**
     * 祝日の突き合わせの元データ。期間が from〜to と重なる weekday・holiday の定期と、
     * その calendar_dates のうち from〜to の行
     */
    async findHolidaySources(params: { from: string; to: string }): Promise<{
        calendars: HolidaySourceCalendar[];
        rows: HolidaySourceRow[];
    }> {
        const { from, to } = params;
        const models = await this.calendarRepository
            .createQueryBuilder('calendar')
            .select('calendar')
            .where(
                '(calendar.start_date <= :to OR calendar.start_date IS NULL)',
                {
                    to,
                },
            )
            .andWhere(
                '(calendar.end_date >= :from OR calendar.end_date IS NULL)',
                {
                    from,
                },
            )
            .andWhere((qb) => this.notExistsSubQuery(qb, CalendarParentModel))
            .andWhere((qb) =>
                this.notExistsSubQuery(qb, CalendarSpecialSettingModel),
            )
            .orderBy('calendar.startDate', 'ASC')
            .addOrderBy('calendar.id', 'ASC')
            .getMany();

        const calendars: HolidaySourceCalendar[] = [];
        for (const model of models) {
            const dayPattern = dayPatternOf(model);
            if (dayPattern === 'other') continue;
            calendars.push({
                id: model.id,
                dayPattern,
                startDate: model.startDate,
                endDate: model.endDate ?? null,
            });
        }
        if (calendars.length === 0) {
            return { calendars, rows: [] };
        }

        const dateModels = await this.calendarDateRepository
            .createQueryBuilder('calendarDate')
            .select('calendarDate')
            .where('calendarDate.calendar_id IN (:...ids)', {
                ids: calendars.map((c) => c.id),
            })
            .andWhere('calendarDate.date >= :from', { from })
            .andWhere('calendarDate.date <= :to', { to })
            .orderBy('calendarDate.date', 'ASC')
            .addOrderBy('calendarDate.calendarId', 'ASC')
            .getMany();

        return {
            calendars,
            rows: dateModels.map((d) => ({
                calendarId: d.calendarId,
                calendarDateId: d.id,
                date: d.date,
                exceptionType: d.exceptionType,
                memo: d.memo,
            })),
        };
    }

    /**
     * 定期の子のカレンダー id を昇順で返す。calendar_special_settings があれば臨時、無ければ運休日つき。
     */
    async findChildCalendarIds(
        params: {
            parentCalendarId: string;
            kinds: ('special' | 'cancellable')[];
        },
        manager?: EntityManager,
    ): Promise<string[]> {
        const { parentCalendarId, kinds } = params;
        if (kinds.length === 0) {
            return [];
        }

        const parentRepository = manager
            ? manager.getRepository(CalendarParentModel)
            : this.calendarParentRepository;
        const rows = await parentRepository
            .createQueryBuilder('parent')
            .select('parent.calendar_id', 'id')
            .addSelect('(setting.id IS NOT NULL)', 'special')
            .leftJoin(
                CalendarSpecialSettingModel,
                'setting',
                'setting.calendar_id = parent.calendar_id',
            )
            .where('parent.parent_calendar_id = :parentCalendarId', {
                parentCalendarId,
            })
            .orderBy('parent.calendar_id', 'ASC')
            .getRawMany<{ id: string; special: boolean }>();

        return rows
            .filter((row) =>
                kinds.includes(row.special ? 'special' : 'cancellable'),
            )
            .map((row) => row.id)
            .sort();
    }

    async findOneBySpecificDate(params: {
        date: string;
    }): Promise<CalendarDetailsDto | undefined> {
        const { date } = params;

        const format = 'YYYY-MM-DD';
        const dateInstance = dayjs(date, format);
        const dateString = dateInstance.format(format);

        const fetched = await this.fetchCandidatesAndExceptions({
            dateString,
            regularOnly: true,
        });
        if (!fetched) {
            return undefined;
        }
        const { candidates, exceptionModels } = fetched;

        const dayOfWeekMatches = this.buildDayOfWeekMatcher(dateString, format);

        const resolvedCalendarId = resolveCalendarIdBySpecificDate({
            candidates: candidates.map((candidate) => ({
                id: candidate.id,
                dayOfWeekMatches: dayOfWeekMatches(candidate),
            })),
            exceptions: exceptionModels.map((exception) => ({
                calendarId: exception.calendarId,
                exceptionType: exception.exceptionType,
            })),
        });

        const result = resolvedCalendarId
            ? candidates.find(
                  (candidate) => candidate.id === resolvedCalendarId,
              )
            : undefined;

        return result ? CalendarDtoBuilder.buildFromModel(result) : undefined;
    }

    /** その日に有効なカレンダーを種類つきで全部返す（regular → special → cancellable） */
    async findManyActiveBySpecificDate(params: {
        date: string;
    }): Promise<ActiveCalendarDto[]> {
        const format = 'YYYY-MM-DD';
        const dateString = dayjs(params.date, format).format(format);

        const fetched = await this.fetchCandidatesAndExceptions({
            dateString,
            regularOnly: false,
        });
        if (!fetched) {
            return [];
        }
        const { candidates, exceptionModels } = fetched;

        const dayOfWeekMatches = this.buildDayOfWeekMatcher(dateString, format);
        const activeIds = resolveActiveCalendarIds({
            candidates: candidates.map((candidate) => ({
                id: candidate.id,
                dayOfWeekMatches: dayOfWeekMatches(candidate),
            })),
            exceptions: exceptionModels.map((exception) => ({
                calendarId: exception.calendarId,
                exceptionType: exception.exceptionType,
            })),
        });
        if (activeIds.length === 0) {
            return [];
        }

        const [parents, settings] = await Promise.all([
            this.calendarParentRepository
                .createQueryBuilder('parent')
                .select('parent')
                .where('parent.calendar_id IN (:...ids)', { ids: activeIds })
                .getMany(),
            this.calendarSpecialSettingRepository
                .createQueryBuilder('setting')
                .select('setting')
                .where('setting.calendar_id IN (:...ids)', { ids: activeIds })
                .getMany(),
        ]);

        const parentsById = new Map<string, string[]>();
        for (const parent of parents) {
            const list = parentsById.get(parent.calendarId) ?? [];
            list.push(parent.parentCalendarId);
            parentsById.set(parent.calendarId, list);
        }
        const settingById = new Map(
            settings.map((setting) => [setting.calendarId, setting]),
        );

        const order: Record<CalendarKind, number> = {
            regular: 0,
            special: 1,
            cancellable: 2,
        };
        const candidateById = new Map(
            candidates.map((candidate) => [candidate.id, candidate]),
        );

        const dtos: ActiveCalendarDto[] = [];
        for (const id of activeIds) {
            const model = candidateById.get(id);
            if (!model) {
                continue;
            }
            const parentCalendarIds = [...(parentsById.get(id) ?? [])].sort();
            const setting = settingById.get(id);
            const dto: ActiveCalendarDto = Object.assign(
                CalendarDtoBuilder.buildFromModel(model),
                {
                    kind: resolveCalendarKind({
                        hasSpecialSetting: setting !== undefined,
                        parentCount: parentCalendarIds.length,
                    }),
                    parentCalendarIds,
                    operationMode: setting?.operationMode ?? null,
                },
            );
            dtos.push(dto);
        }

        // Array.prototype.sort は安定なので、同じ種類の中は候補の順のまま
        return dtos.sort((a, b) => order[a.kind] - order[b.kind]);
    }

    /**
     * 期間内の候補カレンダーと、その日の calendar_dates を取る。
     * 候補が無ければ null（例外テーブルへは問い合わせない）。
     */
    private async fetchCandidatesAndExceptions(params: {
        dateString: string;
        regularOnly: boolean;
    }): Promise<{
        candidates: CalendarModel[];
        exceptionModels: CalendarDateModel[];
    } | null> {
        const { dateString, regularOnly } = params;

        // 曜日規則の判定に必要な期間内の全カレンダーを候補として取得する。
        // （calendar_dates による type1 追加は曜日規則に関わらず候補になり得るため、
        //   従来のように曜日条件で SQL 側に絞り込まない）
        let candidateQb = this.calendarRepository
            .createQueryBuilder('calendar')
            .select('calendar')
            .where(
                '(calendar.start_date <= :date OR calendar.start_date IS NULL)',
                { date: dateString },
            )
            .andWhere(
                '(calendar.end_date >= :date OR calendar.end_date IS NULL)',
                { date: dateString },
            );
        if (regularOnly) {
            candidateQb = candidateQb
                .andWhere((qb) =>
                    this.notExistsSubQuery(qb, CalendarParentModel),
                )
                .andWhere((qb) =>
                    this.notExistsSubQuery(qb, CalendarSpecialSettingModel),
                );
        }
        const candidates = await candidateQb
            .orderBy('calendar.startDate', 'ASC')
            .addOrderBy('calendar.id', 'ASC')
            .getMany();

        if (candidates.length === 0) {
            return null;
        }

        const exceptionModels = await this.calendarDateRepository
            .createQueryBuilder('calendarDate')
            .select('calendarDate')
            .where('calendarDate.date = :date', { date: dateString })
            .andWhere('calendarDate.calendar_id IN (:...calendarIds)', {
                calendarIds: candidates.map((candidate) => candidate.id),
            })
            .getMany();

        return { candidates, exceptionModels };
    }

    /** calendar.id を calendar_id に持つ行が無い、という NOT EXISTS 条件 */
    private notExistsSubQuery(
        qb: SelectQueryBuilder<CalendarModel>,
        target: typeof CalendarParentModel | typeof CalendarSpecialSettingModel,
    ): string {
        const sub = qb
            .subQuery()
            .select('1')
            .from(target, 'sub')
            .where('sub.calendar_id = calendar.id')
            .getQuery();
        return `NOT EXISTS ${sub}`;
    }

    /**
     * 素の曜日規則のみを判定するマッチャーを構築する。
     *
     * 祝日・年末年始・特別ダイヤといった曜日規則の例外は、
     * calendar_dates（type1=追加/type2=除外）と resolveCalendarIdBySpecificDate の
     * 合成に一本化済みのため、ここではハードコードした例外分岐を持たない
     * （T7.3 でハードコード判定を撤去。旧3分岐ロジックは
     * verification/legacy-day-of-week-matcher.ts に凍結し、等価ゲートの
     * 旧経路参照としてのみ残している）。
     */
    private buildDayOfWeekMatcher(
        dateString: string,
        format: string,
    ): (calendar: CalendarModel) => boolean {
        const dayOfWeek = getDayOfWeek(dateString, format);
        return (calendar) =>
            (calendar as unknown as Record<string, boolean>)[dayOfWeek] ===
            true;
    }
}
