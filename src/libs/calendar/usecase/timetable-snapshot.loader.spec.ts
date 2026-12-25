import type { EntityManager } from 'typeorm';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';
import {
    CancellableCalendar,
    RegularCalendar,
    SpecialCalendar,
} from '../domain/calendar.domain.js';
import { TimetableSnapshotLoader } from './timetable-snapshot.loader.js';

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
const regular = (id: string) =>
    RegularCalendar.reconstruct(
        { serviceId: 's', calendarName: id, rule, rows: [] },
        new UniqueEntityId(id),
    );
const special = (id: string, parentIds: string[], dates: string[]) =>
    SpecialCalendar.reconstruct(
        {
            serviceId: 's',
            calendarName: id,
            rule: { ...rule, sunday: false, saturday: false },
            rows: dates.map((date) => ({ date, exceptionType: 1 as const })),
            parentIds,
            operationMode: 'append',
            operatingDates: dates,
        },
        new UniqueEntityId(id),
    );
const cancellable = (id: string, parentId: string, sources: string[]) =>
    CancellableCalendar.reconstruct(
        {
            serviceId: 's',
            calendarName: id,
            rule,
            rows: [],
            parentId,
            sourceSpecialIds: sources,
        },
        new UniqueEntityId(id),
    );

describe('TimetableSnapshotLoader', () => {
    const manager = {} as EntityManager;

    function build() {
        const calls: string[] = [];
        const repository = {
            findManyByIds: vi.fn(async (_m: unknown, ids: string[]) => {
                calls.push(`lock:${ids.join(',')}`);
                return ids.map((id) => regular(id));
            }),
            findChildren: vi.fn(async (_m: unknown, id: string) => {
                calls.push(`children:${id}`);
                if (id === 'r1') {
                    return {
                        specials: [special('sp1', ['r1'], ['2027-01-02'])],
                        cancellables: [cancellable('cn1', 'r1', ['sp1'])],
                    };
                }
                if (id === 'r3') {
                    return {
                        specials: [
                            special('sp3', ['r1', 'r3'], ['2027-01-03']),
                        ],
                        cancellables: [],
                    };
                }
                return { specials: [], cancellables: [] };
            }),
            findSpecialsActiveOn: vi.fn(async () => [
                special('sp1', ['r1'], ['2027-01-02']),
                special('sp9', ['r9'], ['2027-01-09']),
            ]),
            findOperationNumbers: vi.fn(async () => new Map([['sp1', ['10']]])),
        };
        const tripCalendar = {
            findTripIdsByCalendarIds: vi.fn(async () => {
                calls.push('trips');
                return new Map([['cn1', ['t1', 't2']]]);
            }),
            findCalendarIds: vi.fn(async () => new Map([['t9', 'r1']])),
        };
        const loader = new TimetableSnapshotLoader(
            repository as never,
            tripCalendar as never,
        );
        return { loader, repository, tripCalendar, calls };
    }

    it('定期を FOR UPDATE で先に読んでから、子と列車を読む', async () => {
        const { loader, repository, calls } = build();
        await loader.load(manager, ['r2', 'r1', 'r1']);
        expect(repository.findManyByIds).toHaveBeenCalledWith(
            manager,
            ['r1', 'r2'],
            { lock: true },
        );
        expect(calls.indexOf('trips')).toBeGreaterThan(
            calls.indexOf('lock:r1,r2'),
        );
        // ロックのあとで子を読み直す
        expect(calls.lastIndexOf('children:r1')).toBeGreaterThan(
            calls.indexOf('lock:r1,r2'),
        );
    });

    it('子の臨時のほかの親も、昇順でまとめて FOR UPDATE して regulars に入れる', async () => {
        const { loader, repository } = build();
        // r1 の子 sp1 は r1 だけ。r3 を指定すると sp3 の親は r1 と r3
        const snapshot = await loader.load(manager, ['r3']);
        expect(repository.findManyByIds).toHaveBeenNthCalledWith(
            1,
            manager,
            ['r1', 'r3'],
            { lock: true },
        );
        expect(snapshot.regulars.map((r) => r.id.value)).toEqual([
            'r1',
            'r3',
            'r9',
        ]);
    });

    it('関わる日の臨時の親の定期も regulars に入れる', async () => {
        const { loader, repository } = build();
        const snapshot = await loader.load(manager, ['r1']);
        expect(repository.findManyByIds).toHaveBeenLastCalledWith(
            manager,
            ['r9'],
            { lock: true },
        );
        expect(snapshot.regulars.map((r) => r.id.value)).toEqual(['r1', 'r9']);
    });

    it('運休日つきの全列車と、指定された列車を tripCalendarIds に入れる', async () => {
        const { loader, tripCalendar } = build();
        const snapshot = await loader.load(manager, ['r1', 'r2'], {
            tripIds: ['t9'],
        });
        expect(tripCalendar.findTripIdsByCalendarIds).toHaveBeenCalledWith(
            manager,
            ['cn1'],
        );
        expect(Object.fromEntries(snapshot.tripCalendarIds)).toEqual({
            t1: 'cn1',
            t2: 'cn1',
            t9: 'r1',
        });
    });

    it('定期・子・関わる日の臨時（重複なし）・運用番号を入れる', async () => {
        const { loader, repository } = build();
        const snapshot = await loader.load(manager, ['r1', 'r2'], {
            dates: ['2027-01-09'],
        });
        expect(snapshot.regulars.map((r) => r.id.value)).toEqual([
            'r1',
            'r2',
            'r9',
        ]);
        expect(snapshot.specials.map((s) => s.id.value)).toEqual([
            'sp1',
            'sp9',
        ]);
        expect(snapshot.cancellables.map((c) => c.id.value)).toEqual(['cn1']);
        expect(repository.findSpecialsActiveOn).toHaveBeenCalledWith(manager, [
            '2027-01-09',
            '2027-01-02',
        ]);
        expect(repository.findOperationNumbers).toHaveBeenCalledWith(manager, [
            'sp1',
            'sp9',
            'r1',
            'r2',
            'r9',
        ]);
        // 親の定期の id も入る（TimetablePolicy が親と同じ番号を断るのに要る）
        expect(snapshot.regulars.map((r) => r.id.value)).toEqual([
            'r1',
            'r2',
            'r9',
        ]);
        expect(snapshot.operationNumbers.get('sp1')).toEqual(['10']);
    });
});
