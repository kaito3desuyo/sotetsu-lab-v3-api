import type { EntityManager } from 'typeorm';
import { UnexpectedError } from '../../../../core/classes/unexpected-error.js';
import { UniqueEntityId } from '../../../../core/classes/unique-entity-id.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from '../../domain/calendar.domain.js';
import { CalendarCancellationSourceModel } from '../models/calendar-cancellation-source.model.js';
import { CalendarDateModel } from '../models/calendar-date.model.js';
import { CalendarParentModel } from '../models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../models/calendar-special-setting.model.js';
import { CalendarModel } from '../models/calendar.model.js';
import { CalendarRepository } from './calendar.repository.js';

const REGULAR_ID = '00000000-0000-4000-8000-000000000001';
const SPECIAL_ID = '00000000-0000-4000-8000-000000000002';
const CANCELLABLE_ID = '00000000-0000-4000-8000-000000000003';
const SERVICE_ID = '00000000-0000-4000-8000-0000000000aa';

function calendarRow(id: string, name: string): Partial<CalendarModel> {
    return {
        id,
        serviceId: SERVICE_ID,
        calendarName: name,
        sunday: id === REGULAR_ID,
        monday: false,
        tuesday: false,
        wednesday: false,
        thursday: false,
        friday: false,
        saturday: id === REGULAR_ID,
        startDate: '2026-03-14',
        endDate: null,
    };
}

interface FakeData {
    calendars?: Partial<CalendarModel>[];
    dates?: Partial<CalendarDateModel>[];
    parents?: Partial<CalendarParentModel>[];
    settings?: Partial<CalendarSpecialSettingModel>[];
    sources?: Partial<CalendarCancellationSourceModel>[];
}

/** createQueryBuilder(Model, alias) のチェーンを、Model ごとの固定の行で返す偽の manager */
function fakeManager(data: FakeData) {
    /** 流したクエリごとに、対象・ロック・where の条件と値を残す */
    const queries: {
        target: unknown;
        lock: string | null;
        wheres: { sql: string; params: Record<string, unknown> | undefined }[];
    }[] = [];
    const rowsFor = (target: unknown): unknown[] => {
        if (target === CalendarModel) return data.calendars ?? [];
        if (target === CalendarDateModel) return data.dates ?? [];
        if (target === CalendarParentModel) return data.parents ?? [];
        if (target === CalendarSpecialSettingModel) return data.settings ?? [];
        if (target === CalendarCancellationSourceModel)
            return data.sources ?? [];
        return [];
    };
    const manager = {
        createQueryBuilder: (target: unknown) => {
            const qb: Record<string, unknown> = {};
            const record = {
                target,
                lock: null as string | null,
                wheres: [] as {
                    sql: string;
                    params: Record<string, unknown> | undefined;
                }[],
            };
            queries.push(record);
            const chain = new Proxy(qb, {
                get: (_t, prop: string) => {
                    if (prop === 'getMany') return async () => rowsFor(target);
                    if (prop === 'getOne')
                        return async () => rowsFor(target)[0] ?? null;
                    if (prop === 'setLock')
                        return (mode: string) => {
                            record.lock = mode;
                            return chain;
                        };
                    if (prop === 'where' || prop === 'andWhere')
                        return (
                            sql: string,
                            params?: Record<string, unknown>,
                        ) => {
                            record.wheres.push({ sql, params });
                            return chain;
                        };
                    return () => chain;
                },
            });
            return chain;
        },
    };
    return {
        manager: manager as unknown as EntityManager,
        queries,
    };
}

describe('CalendarRepository.findById', () => {
    const repository = new CalendarRepository();

    it('サブテーブルの行が無ければ定期のクラスになる', async () => {
        const { manager } = fakeManager({
            calendars: [calendarRow(REGULAR_ID, '土休日ダイヤ')],
            dates: [
                {
                    calendarId: REGULAR_ID,
                    date: '2026-12-31',
                    exceptionType: 2,
                },
            ],
        });
        const calendar = await repository.findById(manager, REGULAR_ID);
        expect(calendar?.kind).toBe('regular');
        expect(calendar?.id.value).toBe(REGULAR_ID);
        expect(calendar?.props.rule.sunday).toBe(true);
        expect(calendar?.props.rows).toEqual([
            { date: '2026-12-31', exceptionType: 2 },
        ]);
    });

    it('settings があれば臨時のクラスになり、運転日は type1 の日になる', async () => {
        const { manager } = fakeManager({
            calendars: [calendarRow(SPECIAL_ID, '花博臨')],
            dates: [
                {
                    calendarId: SPECIAL_ID,
                    date: '2027-03-20',
                    exceptionType: 1,
                },
                {
                    calendarId: SPECIAL_ID,
                    date: '2027-03-19',
                    exceptionType: 1,
                },
            ],
            parents: [{ calendarId: SPECIAL_ID, parentCalendarId: REGULAR_ID }],
            settings: [{ calendarId: SPECIAL_ID, operationMode: 'append' }],
        });
        const calendar = await repository.findById(manager, SPECIAL_ID);
        expect(calendar?.kind).toBe('special');
        if (!(calendar instanceof SpecialCalendar))
            throw new Error('unreachable');
        expect(calendar.props.parentIds).toEqual([REGULAR_ID]);
        expect(calendar.props.operationMode).toBe('append');
        expect(calendar.props.operatingDates).toEqual([
            '2027-03-19',
            '2027-03-20',
        ]);
    });

    it('親だけを持てば運休日つきのクラスになり、結んだ臨時を持つ', async () => {
        const { manager } = fakeManager({
            calendars: [
                calendarRow(CANCELLABLE_ID, '土休日（花博臨の日は運休）'),
            ],
            parents: [
                { calendarId: CANCELLABLE_ID, parentCalendarId: REGULAR_ID },
            ],
            sources: [
                {
                    cancellableCalendarId: CANCELLABLE_ID,
                    specialCalendarId: SPECIAL_ID,
                },
            ],
        });
        const calendar = await repository.findById(manager, CANCELLABLE_ID);
        expect(calendar?.kind).toBe('cancellable');
        if (!(calendar instanceof CancellableCalendar))
            throw new Error('unreachable');
        expect(calendar.props.parentId).toBe(REGULAR_ID);
        expect(calendar.props.sourceSpecialIds).toEqual([SPECIAL_ID]);
    });

    it('親が 0 の臨時は UnexpectedError', async () => {
        const { manager } = fakeManager({
            calendars: [calendarRow(SPECIAL_ID, '花博臨')],
            settings: [{ calendarId: SPECIAL_ID, operationMode: 'append' }],
        });
        await expect(
            new CalendarRepository().findById(manager, SPECIAL_ID),
        ).rejects.toBeInstanceOf(UnexpectedError);
    });

    it('親が 2 つ以上の運休日つきは UnexpectedError', async () => {
        const { manager } = fakeManager({
            calendars: [calendarRow(CANCELLABLE_ID, '運休日つき')],
            parents: [
                { calendarId: CANCELLABLE_ID, parentCalendarId: REGULAR_ID },
                { calendarId: CANCELLABLE_ID, parentCalendarId: SPECIAL_ID },
            ],
        });
        await expect(
            new CalendarRepository().findById(manager, CANCELLABLE_ID),
        ).rejects.toBeInstanceOf(UnexpectedError);
    });

    it('行が無ければ null を返す', async () => {
        const { manager } = fakeManager({});
        expect(await repository.findById(manager, REGULAR_ID)).toBeNull();
    });

    it('lock を渡すと calendars の読み込みに pessimistic_write が付く', async () => {
        const { manager, queries } = fakeManager({
            calendars: [calendarRow(REGULAR_ID, '土休日ダイヤ')],
        });
        await repository.findById(manager, REGULAR_ID, { lock: true });
        // ロックが付くのは calendars の問い合わせだけ（日付・親・設定・元の読み込みには付かない）
        const locked = queries.filter((q) => q.lock !== null);
        expect(locked).toHaveLength(1);
        expect(locked[0].target).toBe(CalendarModel);
        expect(locked[0].lock).toBe('pessimistic_write');
        expect(locked[0].wheres[0]).toEqual({
            sql: 'c.id IN (:...ids)',
            params: { ids: [REGULAR_ID] },
        });
        expect(queries.length).toBeGreaterThan(1);
    });

    it('lock を渡さなければロックは付かない', async () => {
        const { manager, queries } = fakeManager({
            calendars: [calendarRow(REGULAR_ID, '土休日ダイヤ')],
        });
        await repository.findById(manager, REGULAR_ID);
        expect(queries.some((q) => q.lock !== null)).toBe(false);
    });
});

describe('CalendarRepository.findSpecialsActiveOn', () => {
    const repository = new CalendarRepository();

    it('type1 の行を、渡した日だけで探す', async () => {
        const { manager, queries } = fakeManager({});
        await repository.findSpecialsActiveOn(manager, [
            '2027-03-20',
            '2027-03-21',
        ]);
        const q = queries[0];
        expect(q.target).toBe(CalendarDateModel);
        expect(q.wheres).toEqual([
            {
                sql: 'cd.date IN (:...dates)',
                params: { dates: ['2027-03-20', '2027-03-21'] },
            },
            {
                sql: 'cd.exceptionType = :type',
                params: { type: 1 },
            },
        ]);
    });

    it('日が空なら何も読まない', async () => {
        const { manager, queries } = fakeManager({});
        expect(await repository.findSpecialsActiveOn(manager, [])).toEqual([]);
        expect(queries).toHaveLength(0);
    });
});

describe('CalendarRepository.findManyByIds', () => {
    it('空の id には何も読まず空配列を返す', async () => {
        const { manager } = fakeManager({
            calendars: [calendarRow(REGULAR_ID, '土休日ダイヤ')],
        });
        expect(
            await new CalendarRepository().findManyByIds(manager, []),
        ).toEqual([]);
    });
});

describe('CalendarRepository.save', () => {
    it('開始日が空なら UnexpectedError', async () => {
        const { manager } = fakeManager({});
        const calendar = RegularCalendar.reconstruct(
            {
                serviceId: SERVICE_ID,
                calendarName: 'x',
                rule: {
                    sunday: true,
                    monday: false,
                    tuesday: false,
                    wednesday: false,
                    thursday: false,
                    friday: false,
                    saturday: false,
                    startDate: null,
                    endDate: null,
                },
                rows: [],
            },
            new UniqueEntityId(REGULAR_ID),
        );
        await expect(
            new CalendarRepository().save(manager, calendar),
        ).rejects.toBeInstanceOf(UnexpectedError);
    });
});

describe('CalendarRepository.findRegulars', () => {
    it('findRegulars は臨時と運休日つきを返さない', async () => {
        const { manager, queries } = fakeManager({
            calendars: [
                calendarRow(REGULAR_ID, '土休日ダイヤ'),
                calendarRow(SPECIAL_ID, '花博臨'),
                calendarRow(CANCELLABLE_ID, '土休日ダイヤ（運休）'),
            ],
            parents: [
                { calendarId: SPECIAL_ID, parentCalendarId: REGULAR_ID },
                { calendarId: CANCELLABLE_ID, parentCalendarId: REGULAR_ID },
            ],
            settings: [{ calendarId: SPECIAL_ID, operationMode: 'append' }],
            sources: [
                {
                    cancellableCalendarId: CANCELLABLE_ID,
                    specialCalendarId: SPECIAL_ID,
                },
            ],
        });

        const regulars = await new CalendarRepository().findRegulars(manager);

        // 子の行を持つカレンダーは、NOT EXISTS で SQL の側で除く。読んだあとの型でも除く
        const first = queries[0];
        expect(first.target).toBe(CalendarModel);
        expect(first.lock).toBeNull();
        const sql = first.wheres.map((w) => w.sql).join(' ');
        expect(sql).toContain('NOT EXISTS');
        expect(sql).toContain('calendar_parents');
        expect(sql).toContain('calendar_special_settings');
        expect(regulars.map((r) => r.id.value)).toEqual([REGULAR_ID]);
        expect(regulars[0]).toBeInstanceOf(RegularCalendar);
    });
});
