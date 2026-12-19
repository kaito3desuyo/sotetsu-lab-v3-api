import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from '../domain/calendar.domain.js';
import {
    TimetablePolicy,
    type TimetableChanges,
    type TimetableSnapshot,
} from '../domain/timetable-policy.domain.js';
import { CalendarDatesV3Service } from './calendar-dates.v3.service.js';
import { TimetableCommitEffects } from './timetable-commit-effects.js';

const REGULAR = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const LOCK = "query:SELECT pg_advisory_xact_lock(hashtext('timetable-write'))";

const holidayRule = {
    sunday: true,
    monday: false,
    tuesday: false,
    wednesday: false,
    thursday: false,
    friday: false,
    saturday: true,
    startDate: '2026-01-01',
    endDate: null,
};
const regular = () =>
    RegularCalendar.reconstruct(
        { serviceId: 's', calendarName: '土休日', rule: holidayRule, rows: [] },
        new UniqueEntityId(REGULAR),
    );

describe('CalendarDatesV3Service', () => {
    let calls: string[];
    let found: unknown;
    let snapshot: TimetableSnapshot;
    let changes: TimetableChanges;
    let deps: ReturnType<typeof makeDeps>;
    let service: CalendarDatesV3Service;
    const manager = {
        query: vi.fn(async (sql: string) => {
            calls.push(`query:${sql}`);
        }),
    };

    function makeDeps() {
        return {
            dataSource: {
                transaction: vi.fn(async (cb: (m: unknown) => unknown) => {
                    calls.push('begin');
                    const r = await cb(manager);
                    calls.push('commit');
                    return r;
                }),
            },
            repository: {
                findById: vi.fn(async () => {
                    calls.push('findById');
                    return found;
                }),
                save: vi.fn(async () => {
                    calls.push('save');
                }),
                delete: vi.fn(async () => {
                    calls.push('delete');
                }),
            },
            loader: {
                load: vi.fn(async () => {
                    calls.push('load');
                    return snapshot;
                }),
            },
            trips: { moveTrips: vi.fn(async () => undefined) },
            dates: {
                setMemos: vi.fn(async () => {
                    calls.push('setMemos');
                }),
                findRowsByKeys: vi.fn(async () => {
                    calls.push('findRows');
                    return [{ id: 'row' }];
                }),
            },
            cdn: { invalidate: vi.fn(async () => undefined) },
            shared: { invalidate: vi.fn(async () => undefined) },
            socket: { send: vi.fn(async () => undefined) },
        };
    }

    beforeEach(() => {
        calls = [];
        found = regular();
        snapshot = {
            regulars: [],
            specials: [],
            cancellables: [],
            operationNumbers: new Map(),
            tripCalendarIds: new Map(),
        };
        changes = {
            saved: [],
            deleted: [],
            tripMoves: [],
            touchedCalendarIds: [REGULAR],
        };
        deps = makeDeps();
        service = new CalendarDatesV3Service(
            deps.dataSource as never,
            deps.repository as never,
            deps.loader as never,
            deps.trips as never,
            deps.dates as never,
            new TimetableCommitEffects(
                deps.cdn as never,
                deps.shared as never,
                deps.socket as never,
            ),
        );
        // 今は 2026-10-27 04:30（運行日は 10-27）
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-27T04:30:00+09:00'));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('定期に足すと memo を書き、書いた行を返し、過ぎた日なら sighting-date のタグも捨てる', async () => {
        const spy = vi
            .spyOn(TimetablePolicy, 'addDates')
            .mockReturnValue(changes);
        const result = await service.addDates(REGULAR, [
            { date: '2026-10-01', memo: 'テスト' },
            { date: '2027-11-24' },
        ]);

        expect(deps.loader.load).toHaveBeenCalledWith(manager, [REGULAR], {
            dates: ['2026-10-01', '2027-11-24'],
        });
        expect(spy).toHaveBeenCalledWith(snapshot, {
            calendarId: REGULAR,
            dates: ['2026-10-01', '2027-11-24'],
        });
        expect(calls).toEqual([
            'begin',
            LOCK,
            'findById',
            'load',
            'setMemos',
            'findRows',
            'commit',
        ]);
        expect(deps.dates.setMemos).toHaveBeenCalledWith(manager, REGULAR, [
            { date: '2026-10-01', memo: 'テスト' },
        ]);
        expect(deps.dates.findRowsByKeys).toHaveBeenCalledWith(
            manager,
            REGULAR,
            ['2026-10-01', '2027-11-24'],
        );
        expect(result).toEqual([{ id: 'row' }]);
        const tags = (
            deps.cdn.invalidate.mock.calls as unknown as [{ tags: string[] }][]
        )[0][0].tags;
        expect(tags).toEqual([
            `calendar:${REGULAR}`,
            'sighting-date:2026-10-01',
        ]);
        expect(deps.shared.invalidate).toHaveBeenCalledWith({ tags });
        expect(deps.socket.send).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('臨時は親の id で load する', async () => {
        const parent = regular();
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [parent],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
        });
        found = special;
        vi.spyOn(TimetablePolicy, 'addDates').mockReturnValue(changes);
        await service.addDates(special.id.value, [{ date: '2027-03-27' }]);
        expect(deps.loader.load).toHaveBeenCalledWith(manager, [REGULAR], {
            dates: ['2027-03-27'],
        });
        expect(deps.dates.setMemos).not.toHaveBeenCalled();
    });

    it('removeDates は消して 204 相当（返さない）、過ぎた日のタグも捨てる', async () => {
        const spy = vi
            .spyOn(TimetablePolicy, 'removeDates')
            .mockReturnValue(changes);
        await expect(
            service.removeDates(REGULAR, ['2026-10-01']),
        ).resolves.toBeUndefined();
        expect(spy).toHaveBeenCalled();
        expect(calls).toEqual(['begin', LOCK, 'findById', 'load', 'commit']);
        const tags = (
            deps.cdn.invalidate.mock.calls as unknown as [{ tags: string[] }][]
        )[0][0].tags;
        expect(tags).toContain('sighting-date:2026-10-01');
    });

    it.each([
        ['運休日つき', 'cancel'],
        ['無いカレンダー', 'none'],
    ])('%s は 422 で、load も失効もしない', async (_n, kind) => {
        found =
            kind === 'none'
                ? null
                : CancellableCalendar.reconstruct(
                      {
                          serviceId: 's',
                          calendarName: 'c',
                          rule: holidayRule,
                          rows: [],
                          parentId: REGULAR,
                          sourceSpecialIds: [],
                      },
                      new UniqueEntityId(OTHER),
                  );
        const rejection = service.addDates(OTHER, [{ date: '2027-07-20' }]);
        await expect(rejection).rejects.toBeInstanceOf(UseCaseError);
        if (kind === 'cancel') {
            await expect(rejection).rejects.toThrow(
                '運休日つきダイヤには日付を書けません',
            );
        }
        expect(deps.loader.load).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        expect(deps.socket.send).not.toHaveBeenCalled();
        await expect(
            service.removeDates(OTHER, ['2027-07-20']),
        ).rejects.toBeInstanceOf(UseCaseError);
    });

    it('policy が投げたら memo も失効もしない', async () => {
        vi.spyOn(TimetablePolicy, 'addDates').mockImplementation(() => {
            throw new UseCaseError('すでに日付があります');
        });
        await expect(
            service.addDates(REGULAR, [{ date: '2027-07-20', memo: 'm' }]),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(deps.dates.setMemos).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        expect(deps.socket.send).not.toHaveBeenCalled();
    });
});
