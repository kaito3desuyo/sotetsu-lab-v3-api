import { UseCaseError } from '../../../core/classes/custom-error.js';
import { RevisionDismissedTripsV3Service } from './revision-dismissed-trips.v3.service.js';

const CALENDAR = '11111111-1111-4111-8111-111111111111';
const PREV = '22222222-2222-4222-8222-222222222222';
const T1 = '33333333-3333-4333-8333-333333333331';
const T2 = '33333333-3333-4333-8333-333333333332';
const T3 = '33333333-3333-4333-8333-333333333333';
const LOCK = "query:SELECT pg_advisory_xact_lock(hashtext('timetable-write'))";

describe('RevisionDismissedTripsV3Service', () => {
    let calls: string[];
    let previous: { calendarId: string; calendarIds: string[] } | null;
    let inScope: string[];
    let service: RevisionDismissedTripsV3Service;
    const manager = {
        query: vi.fn(async (sql: string) => {
            calls.push(`query:${sql}`);
        }),
    };
    const dataSource = {
        transaction: vi.fn(async (cb: (m: unknown) => unknown) => {
            calls.push('begin');
            const r = await cb(manager);
            calls.push('commit');
            return r;
        }),
    };
    const scopeReader = {
        read: vi.fn(async (_id: string, m: unknown) => {
            calls.push(m === manager ? 'scope' : 'scope:no-manager');
            return { calendarIds: [CALENDAR], previous };
        }),
    };
    const query = {
        findTripIdsInCalendars: vi.fn(
            async (_p: { tripIds: string[]; calendarIds: string[] }, m) => {
                calls.push(m === manager ? 'find' : 'find:no-manager');
                return inScope;
            },
        ),
    };
    const command = {
        add: vi.fn(async (m: unknown) => {
            calls.push(m === manager ? 'add' : 'add:no-manager');
        }),
        remove: vi.fn(async (m: unknown) => {
            calls.push(m === manager ? 'remove' : 'remove:no-manager');
        }),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        calls = [];
        previous = { calendarId: PREV, calendarIds: [PREV] };
        inScope = [T1, T2];
        service = new RevisionDismissedTripsV3Service(
            dataSource as never,
            scopeReader as never,
            query as never,
            command as never,
        );
    });

    it('ロックの中で、範囲を見て、先に消し、次に足す（すべて manager）', async () => {
        await service.update(CALENDAR, { add: [T1, T2], remove: [T3] });
        expect(calls).toEqual([
            'begin',
            LOCK,
            'scope',
            'find',
            'remove',
            'add',
            'commit',
        ]);
        expect(query.findTripIdsInCalendars).toHaveBeenCalledWith(
            { tripIds: [T1, T2], calendarIds: [PREV] },
            manager,
        );
        expect(command.remove).toHaveBeenCalledWith(manager, CALENDAR, [T3]);
        expect(command.add).toHaveBeenCalledWith(manager, CALENDAR, [T1, T2]);
    });

    it('add に前のダイヤの範囲に無い列車があれば UseCaseError で何も書かない', async () => {
        inScope = [T1];
        await expect(
            service.update(CALENDAR, { add: [T1, T2], remove: [T3] }),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(command.add).not.toHaveBeenCalled();
        expect(command.remove).not.toHaveBeenCalled();
    });

    it('add に同じ id が重なっても 422 にならず、重ならない id で足す', async () => {
        inScope = [T1];
        await service.update(CALENDAR, { add: [T1, T1], remove: [] });
        expect(query.findTripIdsInCalendars).toHaveBeenCalledWith(
            { tripIds: [T1], calendarIds: [PREV] },
            manager,
        );
        expect(command.add).toHaveBeenCalledWith(manager, CALENDAR, [T1]);
    });

    it('前のダイヤが無いときの add は UseCaseError', async () => {
        previous = null;
        await expect(
            service.update(CALENDAR, { add: [T1], remove: [] }),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(command.add).not.toHaveBeenCalled();
    });

    it('remove だけなら範囲も前のダイヤも見ず、前のダイヤが無くても消せる', async () => {
        previous = null;
        await service.update(CALENDAR, { add: [], remove: [T1] });
        expect(scopeReader.read).not.toHaveBeenCalled();
        expect(query.findTripIdsInCalendars).not.toHaveBeenCalled();
        expect(command.remove).toHaveBeenCalledWith(manager, CALENDAR, [T1]);
        expect(command.add).not.toHaveBeenCalled();
    });

    it('同じ id が両方にあれば、消してから足して印を残す', async () => {
        inScope = [T1];
        await service.update(CALENDAR, { add: [T1], remove: [T1] });
        expect(calls.indexOf('remove')).toBeLessThan(calls.indexOf('add'));
    });

    it('add が空なら add の SQL を流さず、remove が空なら remove の SQL を流さない', async () => {
        await service.update(CALENDAR, { add: [], remove: [T1] });
        expect(command.add).not.toHaveBeenCalled();
        calls = [];
        inScope = [T1];
        vi.clearAllMocks();
        await service.update(CALENDAR, { add: [T1], remove: [] });
        expect(command.remove).not.toHaveBeenCalled();
        expect(command.add).toHaveBeenCalledTimes(1);
    });

    it('両方が空なら何も書かず、トランザクションも開かない', async () => {
        await service.update(CALENDAR, { add: [], remove: [] });
        expect(dataSource.transaction).not.toHaveBeenCalled();
        expect(command.add).not.toHaveBeenCalled();
        expect(command.remove).not.toHaveBeenCalled();
    });
});
