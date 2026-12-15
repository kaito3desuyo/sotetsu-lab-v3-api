import { NotFoundException } from '@nestjs/common';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from '../domain/calendar.domain.js';
import { TimetablePolicy } from '../domain/timetable-policy.domain.js';
import type { TimetableSnapshot } from '../domain/timetable-policy.domain.js';
import { SpecialTimetableV3Service } from './special-timetable.v3.service.js';

const R1 = '11111111-1111-4111-8111-111111111111';
const rule = {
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
        { serviceId: 's', calendarName: '土休日', rule, rows: [] },
        new UniqueEntityId(R1),
    );

const LOCK = "query:SELECT pg_advisory_xact_lock(hashtext('timetable-write'))";

describe('SpecialTimetableV3Service', () => {
    const manager = {
        tag: 'manager',
        query: vi.fn(async (sql: string) => {
            calls.push(`query:${sql}`);
        }),
    };
    let calls: string[];
    let snapshot: TimetableSnapshot;
    let deps: ReturnType<typeof makeDeps>;
    let service: SpecialTimetableV3Service;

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
                save: vi.fn(async (_m: unknown, c: { kind: string }) => {
                    calls.push(`save:${c.kind}`);
                }),
                delete: vi.fn(async (_m: unknown, c: { kind: string }) => {
                    calls.push(`delete:${c.kind}`);
                }),
                findById: vi.fn(),
                countUsage: vi.fn(),
            },
            loader: {
                load: vi.fn(async () => {
                    calls.push('load');
                    return snapshot;
                }),
            },
            trips: {
                moveTrips: vi.fn(async () => {
                    calls.push('moveTrips');
                }),
            },
            query: {
                findOneById: vi.fn(async (id: string) => ({ id })),
                findMany: vi.fn(),
            },
            cdn: {
                invalidate: vi.fn(async () => {
                    calls.push('cdn');
                }),
            },
            shared: {
                invalidate: vi.fn(async () => {
                    calls.push('shared');
                }),
            },
            socket: {
                send: vi.fn(async () => {
                    calls.push('socket');
                }),
            },
            operations: {
                findById: vi.fn(),
                insertMany: vi.fn(
                    async (
                        _m: unknown,
                        items: {
                            calendarId: string;
                            operationNumber: string;
                        }[],
                    ) => {
                        calls.push('insertOperations');
                        return items.map((i, n) => ({
                            id: `op-${n}`,
                            createdAt: new Date(0),
                            updatedAt: new Date(0),
                            ...i,
                        }));
                    },
                ),
                copyFromParent: vi.fn(async () => {
                    calls.push('copyOperations');
                    return [
                        {
                            id: 'op-n',
                            calendarId: 'x',
                            operationNumber: '100',
                            createdAt: new Date(0),
                            updatedAt: new Date(0),
                        },
                    ];
                }),
                findTripIdsReferencedByCalendar: vi.fn(
                    async () => new Set<string>(),
                ),
                deleteByIds: vi.fn(async () => {
                    calls.push('deleteOperations');
                }),
                findIdsByCalendarId: vi.fn(async () => {
                    calls.push('lockOperations');
                    return ['op-a', 'op-b'];
                }),
                countSightingsByOperationIds: vi.fn(async () => {
                    calls.push('countSightings');
                    return 0;
                }),
                findTripCalendarIdsByOperationIds: vi.fn(async () => {
                    calls.push('findListCalendars');
                    return ['cancel-cal'];
                }),
                clearNextReferencesToOperations: vi.fn(async () => {
                    calls.push('clearNext');
                }),
                deleteTripOperationListsByOperationIds: vi.fn(async () => {
                    calls.push('deleteLists');
                }),
                countUsage: vi.fn(async () => ({
                    tripOperationListCount: 0,
                    sightingCount: 0,
                })),
            },
        };
    }

    beforeEach(() => {
        calls = [];
        snapshot = {
            regulars: [regular()],
            specials: [],
            cancellables: [],
            operationNumbers: new Map(),
            tripCalendarIds: new Map(),
        };
        deps = makeDeps();
        service = new SpecialTimetableV3Service(
            deps.dataSource as never,
            deps.repository as never,
            deps.loader as never,
            deps.trips as never,
            deps.query as never,
            deps.cdn as never,
            deps.shared as never,
            deps.socket as never,
            deps.operations as never,
        );
    });

    const input = {
        calendarName: '臨時',
        parentCalendarIds: [R1],
        operationMode: 'append' as const,
        operatingDates: ['2027-03-20'],
    };

    it('create は読み込み → 決まり → save → moveTrips の順で、コミットのあとに失効と socket を呼ぶ', async () => {
        const result = await service.create(input);

        expect(deps.loader.load).toHaveBeenCalledWith(manager, [R1], {
            dates: ['2027-03-20'],
        });
        expect(calls).toEqual([
            'begin',
            LOCK,
            'load',
            'save:special',
            'moveTrips',
            'commit',
            expect.stringMatching(/cdn|shared|socket/),
            expect.stringMatching(/cdn|shared|socket/),
            expect.stringMatching(/cdn|shared|socket/),
        ]);
        const savedSpecial = deps.repository.save.mock
            .calls[0][1] as unknown as SpecialCalendar;
        const specialId = savedSpecial.id.value;
        const tags = [`calendar:${specialId}`, `calendar:${R1}`];
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
        expect(deps.shared.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
        expect(deps.socket.send).toHaveBeenCalledWith({ type: 'timetable' });
        expect(result).toEqual({ id: specialId });
    });

    it('決まりが UseCaseError を投げたらそのまま上げ、保存も失効もしない', async () => {
        const error = new UseCaseError('だめ', {});
        vi.spyOn(TimetablePolicy, 'createSpecial').mockImplementation(() => {
            throw error;
        });

        await expect(service.create(input)).rejects.toBe(error);
        expect(deps.repository.save).not.toHaveBeenCalled();
        expect(deps.trips.moveTrips).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        expect(deps.shared.invalidate).not.toHaveBeenCalled();
        expect(deps.socket.send).not.toHaveBeenCalled();
        vi.restoreAllMocks();
    });

    it('setReplacedTrips は列車を結び、作った運休日つきを先に保存してから列車を付け替える', async () => {
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [snapshot.regulars[0]],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
        });
        snapshot.specials = [special];
        snapshot.tripCalendarIds = new Map([['t1', R1]]);
        deps.repository.findById.mockResolvedValue(special);

        await service.setReplacedTrips(special.id.value, ['t1']);

        expect(deps.loader.load).toHaveBeenCalledWith(manager, [R1], {
            tripIds: ['t1'],
            dates: ['2027-03-20'],
        });
        expect(calls.slice(0, 6)).toEqual([
            'begin',
            LOCK,
            'load',
            'save:cancellable',
            'moveTrips',
            'commit',
        ]);
        const [, moves] = deps.trips.moveTrips.mock.calls[0] as unknown as [
            unknown,
            { tripId: string; calendarId: string }[],
        ];
        const saved = deps.repository.save.mock
            .calls[0][1] as CancellableCalendar;
        expect(moves).toEqual([{ tripId: 't1', calendarId: saved.id.value }]);
        expect(saved).toBeInstanceOf(CancellableCalendar);
    });

    it('deleteOneById は列車が残っていれば消さず、失効もしない', async () => {
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [snapshot.regulars[0]],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
        });
        snapshot.specials = [special];
        deps.repository.findById.mockResolvedValue(special);
        deps.repository.countUsage.mockResolvedValue({
            tripCount: 1,
        });

        await expect(
            service.deleteOneById(special.id.value),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(deps.repository.delete).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    it('deleteOneById は使われていなければ消してから失効する', async () => {
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [snapshot.regulars[0]],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
        });
        snapshot.specials = [special];
        deps.repository.findById.mockResolvedValue(special);
        deps.repository.countUsage.mockResolvedValue({
            tripCount: 0,
        });

        await service.deleteOneById(special.id.value);

        expect(calls.slice(0, 12)).toEqual([
            'begin',
            LOCK,
            'load',
            'lockOperations',
            'countSightings',
            'findListCalendars',
            'clearNext',
            'deleteLists',
            'deleteOperations',
            'moveTrips',
            'delete:special',
            'commit',
        ]);
        expect(
            deps.operations.deleteTripOperationListsByOperationIds,
        ).toHaveBeenCalledWith(manager, ['op-a', 'op-b']);
        expect(deps.operations.deleteByIds).toHaveBeenCalledWith(manager, [
            'op-a',
            'op-b',
        ]);
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining([
                `calendar:${special.id.value}`,
                `calendar:${R1}`,
                'calendar:cancel-cal',
            ]),
        });
        expect(deps.socket.send).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('deleteOneById は目撃のある運用があれば何も消さず、失効もしない', async () => {
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [snapshot.regulars[0]],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
        });
        snapshot.specials = [special];
        deps.repository.findById.mockResolvedValue(special);
        deps.repository.countUsage.mockResolvedValue({
            tripCount: 0,
        });
        deps.operations.countSightingsByOperationIds.mockResolvedValue(1);

        await expect(service.deleteOneById(special.id.value)).rejects.toThrow(
            /目撃が残っている/,
        );
        expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
        expect(
            deps.operations.deleteTripOperationListsByOperationIds,
        ).not.toHaveBeenCalled();
        expect(deps.repository.delete).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    it('DELETE は置き換えた列車が運休日つきに残っていても、列車を親へ戻して運休日つきを消し、親の失効タグを出す', async () => {
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [snapshot.regulars[0]],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
        });
        const cancel = CancellableCalendar.createFor(snapshot.regulars[0], [
            special,
        ]);
        snapshot.specials = [special];
        snapshot.cancellables = [cancel];
        snapshot.tripCalendarIds = new Map([['t1', cancel.id.value]]);
        deps.repository.findById.mockResolvedValue(special);
        deps.repository.countUsage.mockResolvedValue({
            tripCount: 0,
        });

        await expect(
            service.deleteOneById(special.id.value),
        ).resolves.toBeUndefined();

        expect(deps.trips.moveTrips).toHaveBeenCalledWith(manager, [
            { tripId: 't1', calendarId: R1 },
        ]);
        const deletedKinds = deps.repository.delete.mock.calls.map(
            (c) => (c[1] as unknown as { id: { value: string } }).id.value,
        );
        expect(deletedKinds).toEqual(
            expect.arrayContaining([cancel.id.value, special.id.value]),
        );
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining([`calendar:${R1}`]),
        });
    });

    it('update・deleteOneById・setReplacedTrips は臨時でない id を 422 にする', async () => {
        deps.repository.findById.mockResolvedValue(regular());
        await expect(service.update('x', {})).rejects.toBeInstanceOf(
            UseCaseError,
        );
        await expect(service.deleteOneById('x')).rejects.toBeInstanceOf(
            UseCaseError,
        );
        await expect(service.setReplacedTrips('x', [])).rejects.toBeInstanceOf(
            UseCaseError,
        );
        expect(deps.loader.load).not.toHaveBeenCalled();
    });

    const appendSpecial = () => {
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [snapshot.regulars[0]],
            operationMode: 'append',
            operatingDates: ['2027-03-20'],
        });
        snapshot.specials = [special];
        deps.repository.findById.mockResolvedValue(special);
        return special;
    };

    it('addOperations は運用を書いてから、臨時と親の失効タグを出す', async () => {
        const special = appendSpecial();

        const result = await service.addOperations(special.id.value, [
            '91K',
            '92K',
        ]);

        expect(deps.loader.load).toHaveBeenCalledWith(manager, [R1], {
            dates: ['2027-03-20'],
        });
        expect(calls.slice(0, 5)).toEqual([
            'begin',
            LOCK,
            'load',
            'moveTrips',
            'insertOperations',
        ]);
        expect(calls[5]).toBe('commit');
        expect(result.map((o) => o.operationNumber)).toEqual(['91K', '92K']);
        const tags = [`calendar:${special.id.value}`, `calendar:${R1}`];
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
        expect(deps.shared.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
        expect(deps.socket.send).toHaveBeenCalledWith({ type: 'timetable' });
        expect(deps.cdn.invalidate).toHaveBeenCalledTimes(1);
        expect(deps.shared.invalidate).toHaveBeenCalledTimes(1);
        expect(deps.socket.send).toHaveBeenCalledTimes(1);
    });

    it('addOperations は親と同じ番号なら 422 で、書かず失効もしない', async () => {
        const special = appendSpecial();
        snapshot.operationNumbers = new Map([[R1, ['10']]]);

        await expect(
            service.addOperations(special.id.value, ['10']),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(deps.operations.insertMany).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    it('removeOperation は消してから、臨時と親の失効タグを出す', async () => {
        const special = appendSpecial();
        deps.operations.findById.mockResolvedValue({
            id: 'op-1',
            calendarId: special.id.value,
        });

        await service.removeOperation(special.id.value, 'op-1');

        expect(deps.operations.findById).toHaveBeenCalledWith(manager, 'op-1', {
            lock: true,
        });
        expect(deps.operations.deleteByIds).toHaveBeenCalledWith(manager, [
            'op-1',
        ]);
        const tags = [`calendar:${special.id.value}`, `calendar:${R1}`];
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
        expect(deps.shared.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
        expect(deps.cdn.invalidate).toHaveBeenCalledTimes(1);
        expect(deps.shared.invalidate).toHaveBeenCalledTimes(1);
        expect(deps.socket.send).toHaveBeenCalledTimes(1);
        // 先に snapshot を読み、そのあとで運用の行をロックする
        expect(deps.loader.load.mock.invocationCallOrder[0]).toBeLessThan(
            deps.operations.findById.mock.invocationCallOrder[0],
        );
    });

    it('removeOperation は別の臨時の運用・無い運用なら 404', async () => {
        const special = appendSpecial();
        deps.operations.findById.mockResolvedValueOnce({
            id: 'op-1',
            calendarId: 'other',
        });
        await expect(
            service.removeOperation(special.id.value, 'op-1'),
        ).rejects.toBeInstanceOf(NotFoundException);
        deps.operations.findById.mockResolvedValueOnce(null);
        await expect(
            service.removeOperation(special.id.value, 'op-2'),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    it('removeOperation は割り当てか目撃が残っていれば 422', async () => {
        const special = appendSpecial();
        deps.operations.findById.mockResolvedValue({
            id: 'op-1',
            calendarId: special.id.value,
        });
        deps.operations.countUsage.mockResolvedValue({
            tripOperationListCount: 0,
            sightingCount: 1,
        });
        await expect(
            service.removeOperation(special.id.value, 'op-1'),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
    });

    it('copyOperationsFromParent は replace なら写してから、臨時と親の失効タグを出す', async () => {
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [snapshot.regulars[0]],
            operationMode: 'replace',
            operatingDates: ['2027-03-20'],
        });
        snapshot.specials = [special];
        deps.repository.findById.mockResolvedValue(special);

        const result = await service.copyOperationsFromParent(special.id.value);

        expect(deps.operations.copyFromParent).toHaveBeenCalledWith(manager, {
            fromCalendarId: R1,
            toCalendarId: special.id.value,
        });
        expect(calls.slice(0, 6)).toEqual([
            'begin',
            LOCK,
            'load',
            'moveTrips',
            'copyOperations',
            'findListCalendars',
        ]);
        expect(
            deps.operations.findTripCalendarIdsByOperationIds,
        ).toHaveBeenCalledWith(manager, ['op-n']);
        expect(result.map((o) => o.operationNumber)).toEqual(['100']);
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining([
                `calendar:${special.id.value}`,
                `calendar:${R1}`,
                'calendar:cancel-cal',
            ]),
        });
        expect(deps.cdn.invalidate).toHaveBeenCalledTimes(1);
        expect(deps.shared.invalidate).toHaveBeenCalledTimes(1);
        expect(deps.socket.send).toHaveBeenCalledTimes(1);
    });

    it('copyOperationsFromParent は append か、運用が既にあれば 422 で写さない', async () => {
        const special = appendSpecial();
        await expect(
            service.copyOperationsFromParent(special.id.value),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(deps.operations.copyFromParent).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });
});
