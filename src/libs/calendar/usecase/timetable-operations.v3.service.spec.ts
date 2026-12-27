import { ConflictException, NotFoundException } from '@nestjs/common';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from '../domain/calendar.domain.js';
import type { TimetableSnapshot } from '../domain/timetable-policy.domain.js';
import { TimetableCommitEffects } from './timetable-commit-effects.js';
import { TimetableOperationsV3Service } from './timetable-operations.v3.service.js';

const R1 = '11111111-1111-4111-8111-111111111111';
const LOCK = "query:SELECT pg_advisory_xact_lock(hashtext('timetable-write'))";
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

describe('TimetableOperationsV3Service', () => {
    let calls: string[];
    let found: unknown;
    let snapshot: TimetableSnapshot;
    let current: { id: string; calendarId: string; operationNumber: string }[];
    let deps: ReturnType<typeof makeDeps>;
    let service: TimetableOperationsV3Service;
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
                save: vi.fn(async () => undefined),
                delete: vi.fn(async () => undefined),
            },
            loader: {
                load: vi.fn(async () => {
                    calls.push('load');
                    return snapshot;
                }),
            },
            trips: { moveTrips: vi.fn(async () => undefined) },
            operations: {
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
                findByCalendarId: vi.fn(async () => {
                    calls.push('findByCalendar');
                    return current;
                }),
                findByIds: vi.fn(async () => {
                    calls.push('findByIds');
                    return [] as {
                        id: string;
                        calendarId: string;
                        operationNumber: string;
                    }[];
                }),
                countUsageByIds: vi.fn(async () => {
                    calls.push('countUsage');
                    return new Map<
                        string,
                        {
                            tripOperationListCount: number;
                            sightingCount: number;
                        }
                    >();
                }),
                deleteByIds: vi.fn(async () => {
                    calls.push('deleteOperations');
                }),
            },
            cdn: { invalidate: vi.fn(async () => true) },
            shared: {
                invalidateAfterWrite: vi.fn(async () => new Map()),
                forgetWrite: vi.fn(async () => undefined),
            },
            socket: { send: vi.fn(async () => undefined) },
        };
    }

    beforeEach(() => {
        calls = [];
        current = [];
        found = regular();
        snapshot = {
            regulars: [regular()],
            specials: [],
            cancellables: [],
            operationNumbers: new Map(),
            tripCalendarIds: new Map(),
        };
        deps = makeDeps();
        service = new TimetableOperationsV3Service(
            deps.dataSource as never,
            deps.repository as never,
            deps.loader as never,
            deps.trips as never,
            deps.operations as never,
            new TimetableCommitEffects(
                deps.cdn as never,
                deps.shared as never,
                deps.socket as never,
            ),
        );
    });

    const child = (mode: 'append' | 'replace') => {
        const special = SpecialCalendar.create({
            serviceId: 's',
            calendarName: '臨時',
            parents: [snapshot.regulars[0]],
            operationMode: mode,
            operatingDates: ['2027-03-20'],
        });
        snapshot.specials = [special];
        return special;
    };

    const cancellable = () => {
        const special = child('replace');
        return CancellableCalendar.createFor(snapshot.regulars[0], [special]);
    };

    it('定期に足すと addRegularOperations を通し、定期と子のタグで捨てる', async () => {
        const special = child('replace');
        const result = await service.addOperations(R1, ['91K', '92K']);

        expect(deps.loader.load).toHaveBeenCalledWith(manager, [R1], {});
        expect(calls).toEqual([
            'begin',
            LOCK,
            'findById',
            'load',
            'insertOperations',
            'commit',
        ]);
        expect(deps.operations.insertMany).toHaveBeenCalledWith(manager, [
            { calendarId: R1, operationNumber: '91K' },
            { calendarId: R1, operationNumber: '92K' },
        ]);
        expect(result.map((o) => o.operationNumber)).toEqual(['91K', '92K']);
        const tags = [`calendar:${R1}`, `calendar:${special.id.value}`];
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
        expect(deps.shared.invalidateAfterWrite).toHaveBeenCalledWith(
            expect.objectContaining({
                tags: expect.arrayContaining(tags),
            }),
        );
        expect(deps.socket.send).toHaveBeenCalledTimes(1);
    });

    it('定期に足すとき重なる番号は 422 で、書かず失効もしない', async () => {
        snapshot.operationNumbers = new Map([[R1, ['10']]]);
        await expect(service.addOperations(R1, ['10'])).rejects.toBeInstanceOf(
            UseCaseError,
        );
        expect(deps.operations.insertMany).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    it('臨時に足すと addOperations を通す', async () => {
        const special = child('append');
        found = special;
        const result = await service.addOperations(special.id.value, ['91K']);

        expect(deps.loader.load).toHaveBeenCalledWith(manager, [R1], {
            dates: ['2027-03-20'],
        });
        expect(deps.operations.insertMany).toHaveBeenCalledWith(manager, [
            { calendarId: special.id.value, operationNumber: '91K' },
        ]);
        expect(result).toHaveLength(1);
        const tags = [`calendar:${special.id.value}`, `calendar:${R1}`];
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
    });

    it('運休日つきは 422', async () => {
        const cancel = cancellable();
        found = cancel;
        await expect(
            service.addOperations(cancel.id.value, ['91K']),
        ).rejects.toBeInstanceOf(UseCaseError);
        await expect(
            service.removeOperations(cancel.id.value, ['op-1']),
        ).rejects.toBeInstanceOf(UseCaseError);
        found = null;
        await expect(
            service.addOperations('x', ['91K']),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(deps.loader.load).not.toHaveBeenCalled();
        expect(deps.operations.insertMany).not.toHaveBeenCalled();
        expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    it('removeOperations はほかのカレンダーの運用が 1 つでも混ざれば 404 で何も消さない', async () => {
        deps.operations.findByIds.mockResolvedValueOnce([
            { id: 'op-1', calendarId: R1, operationNumber: '1' },
            { id: 'op-2', calendarId: 'other', operationNumber: '2' },
        ]);
        await expect(
            service.removeOperations(R1, ['op-1', 'op-2']),
        ).rejects.toBeInstanceOf(NotFoundException);
        // 無い id が混ざった場合も同じ
        deps.operations.findByIds.mockResolvedValueOnce([
            { id: 'op-1', calendarId: R1, operationNumber: '1' },
        ]);
        await expect(
            service.removeOperations(R1, ['op-1', 'op-3']),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    it('removeOperations は使用数を数えてから消す', async () => {
        const special = child('replace');
        deps.operations.findByIds.mockImplementationOnce(async () => {
            calls.push('findByIds');
            return [
                { id: 'op-1', calendarId: R1, operationNumber: '1' },
                { id: 'op-2', calendarId: R1, operationNumber: '2' },
            ];
        });
        await service.removeOperations(R1, ['op-1', 'op-2', 'op-1']);

        // snapshot を先に読み、そのあとで運用の行をロックして数える
        expect(calls).toEqual([
            'begin',
            LOCK,
            'findById',
            'load',
            'findByIds',
            'countUsage',
            'deleteOperations',
            'commit',
        ]);
        expect(deps.operations.findByIds).toHaveBeenCalledWith(
            manager,
            ['op-1', 'op-2'],
            { lock: true },
        );
        expect(deps.operations.countUsageByIds).toHaveBeenCalledWith(manager, [
            'op-1',
            'op-2',
        ]);
        expect(deps.operations.deleteByIds).toHaveBeenCalledWith(manager, [
            'op-1',
            'op-2',
        ]);
        const tags = [`calendar:${R1}`, `calendar:${special.id.value}`];
        expect(deps.cdn.invalidate).toHaveBeenCalledWith({
            tags: expect.arrayContaining(tags),
        });
        expect(deps.socket.send).toHaveBeenCalledTimes(1);
    });

    it('removeOperations は列車か目撃が残っていれば 422 で何も消さない', async () => {
        deps.operations.findByIds.mockResolvedValueOnce([
            { id: 'op-1', calendarId: R1, operationNumber: '1' },
        ]);
        deps.operations.countUsageByIds.mockResolvedValueOnce(
            new Map([
                ['op-1', { tripOperationListCount: 0, sightingCount: 2 }],
            ]),
        );
        await expect(
            service.removeOperations(R1, ['op-1']),
        ).rejects.toBeInstanceOf(UseCaseError);
        expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
        expect(deps.cdn.invalidate).not.toHaveBeenCalled();
    });

    describe('replaceOperations', () => {
        const op = (id: string, n: string) => ({
            id,
            calendarId: R1,
            operationNumber: n,
        });

        it('足す番号と消す運用を出し、消す → 足すの順に 1 回で書く', async () => {
            const special = child('replace');
            current = [op('op-1', '1'), op('op-2', '2')];
            snapshot.operationNumbers = new Map([[R1, ['1', '2']]]);
            await service.replaceOperations(R1, ['2', '3']);

            expect(calls).toEqual([
                'begin',
                LOCK,
                'findById',
                'load',
                'findByCalendar',
                'countUsage',
                'deleteOperations',
                'insertOperations',
                'commit',
            ]);
            expect(deps.operations.findByCalendarId).toHaveBeenCalledWith(
                manager,
                R1,
                { lock: true },
            );
            expect(deps.operations.deleteByIds).toHaveBeenCalledWith(manager, [
                'op-1',
            ]);
            expect(deps.operations.insertMany).toHaveBeenCalledWith(manager, [
                { calendarId: R1, operationNumber: '3' },
            ]);
            const tags = [`calendar:${R1}`, `calendar:${special.id.value}`];
            expect(deps.cdn.invalidate).toHaveBeenCalledWith({
                tags: expect.arrayContaining(tags),
            });
            expect(deps.socket.send).toHaveBeenCalledTimes(1);
        });

        describe('読んだときの番号（expectedOperationNumbers）', () => {
            it('今の番号と違えば、ロックの中で読んでから 409 で断り、何も書かない', async () => {
                current = [op('op-1', '1'), op('op-2', '2')];
                await expect(
                    service.replaceOperations(R1, ['1', '3'], ['1']),
                ).rejects.toBeInstanceOf(ConflictException);
                expect(calls.slice(0, 5)).toEqual([
                    'begin',
                    LOCK,
                    'findById',
                    'load',
                    'findByCalendar',
                ]);
                expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
                expect(deps.operations.insertMany).not.toHaveBeenCalled();
                expect(deps.cdn.invalidate).not.toHaveBeenCalled();
            });

            it('並びが違うだけなら同じとみなして書く', async () => {
                current = [op('op-1', '1'), op('op-2', '2')];
                snapshot.operationNumbers = new Map([[R1, ['1', '2']]]);
                await service.replaceOperations(R1, ['2', '3'], ['2', '1']);
                expect(deps.operations.insertMany).toHaveBeenCalled();
            });

            it('省けば確かめない（今までどおり）', async () => {
                current = [op('op-1', '1'), op('op-2', '2')];
                snapshot.operationNumbers = new Map([[R1, ['1', '2']]]);
                await service.replaceOperations(R1, ['2', '3']);
                expect(deps.operations.insertMany).toHaveBeenCalled();
            });
        });

        it('変わる番号が無ければ何もせず失効もしない', async () => {
            current = [op('op-1', '1')];
            await service.replaceOperations(R1, ['1']);
            expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
            expect(deps.operations.insertMany).not.toHaveBeenCalled();
            expect(deps.cdn.invalidate).not.toHaveBeenCalled();
            expect(deps.socket.send).not.toHaveBeenCalled();
        });

        it('空の一覧は全部消す', async () => {
            current = [op('op-1', '1')];
            await service.replaceOperations(R1, []);
            expect(deps.operations.deleteByIds).toHaveBeenCalledWith(manager, [
                'op-1',
            ]);
            expect(deps.operations.insertMany).toHaveBeenCalledWith(
                manager,
                [],
            );
        });

        it('消す運用に列車か目撃が残っていれば 422 で何も書かない', async () => {
            current = [op('op-1', '1')];
            deps.operations.countUsageByIds.mockResolvedValueOnce(
                new Map([
                    ['op-1', { tripOperationListCount: 1, sightingCount: 0 }],
                ]),
            );
            await expect(service.replaceOperations(R1, ['9'])).rejects.toThrow(
                '列車か目撃が残っている運用は削除できません: 1',
            );
            expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
            expect(deps.operations.insertMany).not.toHaveBeenCalled();
            expect(deps.cdn.invalidate).not.toHaveBeenCalled();
        });

        it('足す番号が追加の臨時と重なれば 422 で、消す側も書かない', async () => {
            const special = child('append');
            snapshot.operationNumbers = new Map([
                [R1, ['1']],
                [special.id.value, ['91K']],
            ]);
            current = [op('op-1', '1')];
            await expect(
                service.replaceOperations(R1, ['91K']),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(deps.operations.deleteByIds).not.toHaveBeenCalled();
            expect(deps.operations.insertMany).not.toHaveBeenCalled();
        });

        it('運休日つきは 422', async () => {
            found = cancellable();
            await expect(
                service.replaceOperations('x', ['1']),
            ).rejects.toBeInstanceOf(UseCaseError);
            expect(deps.operations.insertMany).not.toHaveBeenCalled();
        });
    });
});
