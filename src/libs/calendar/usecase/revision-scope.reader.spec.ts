import type { EntityManager } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import type { DayPattern } from '../domain/calendar-rule.js';
import type { CalendarQuery } from '../infrastructure/queries/calendar.query.js';
import { RevisionScopeReader } from './revision-scope.reader.js';

type Regular = {
    id: string;
    dayPattern: DayPattern;
    startDate: string | null;
};

describe('RevisionScopeReader', () => {
    const regulars: Regular[] = [
        { id: 'wd2025', dayPattern: 'weekday', startDate: '2025-03-15' },
        { id: 'wd2026', dayPattern: 'weekday', startDate: '2026-03-14' },
        { id: 'wd2027', dayPattern: 'weekday', startDate: '2027-03-13' },
        { id: 'hd2026', dayPattern: 'holiday', startDate: '2026-03-14' },
        { id: 'other1', dayPattern: 'other', startDate: '2026-03-14' },
    ];

    function build(
        list: Regular[] = regulars,
        children: Record<string, string[]> = {},
    ) {
        const findRegularsForRevision = vi.fn().mockResolvedValue(list);
        const findChildCalendarIds = vi
            .fn()
            .mockImplementation(
                async (p: { parentCalendarId: string }) =>
                    children[p.parentCalendarId] ?? [],
            );
        const reader = new RevisionScopeReader({
            findRegularsForRevision,
            findChildCalendarIds,
        } as unknown as CalendarQuery);
        return { reader, findRegularsForRevision, findChildCalendarIds };
    }

    it('同じ形で startDate が 1 つ前のダイヤを選ぶ', async () => {
        const { reader } = build();
        const scope = await reader.read('wd2027');
        expect(scope.calendarIds).toEqual(['wd2027']);
        expect(scope.previous).toEqual({
            calendarId: 'wd2026',
            startDate: '2026-03-14',
            calendarIds: ['wd2026'],
        });
    });

    it('土休日は土休日どうしで選ぶ', async () => {
        const { reader } = build();
        const scope = await reader.read('hd2026');
        expect(scope.previous).toBeNull();
    });

    it('前が無ければ previous は null', async () => {
        const { reader } = build();
        expect((await reader.read('wd2025')).previous).toBeNull();
    });

    it('startDate が同じ候補が 2 つあれば id の小さいほうを選ぶ', async () => {
        const { reader } = build([
            { id: 'b', dayPattern: 'weekday', startDate: '2026-03-14' },
            { id: 'a', dayPattern: 'weekday', startDate: '2026-03-14' },
            { id: 'c', dayPattern: 'weekday', startDate: '2027-03-13' },
        ]);
        expect((await reader.read('c')).previous?.calendarId).toBe('a');
    });

    it('startDate が無い定期は前に選ばれず、対象にすると前が無い', async () => {
        const { reader } = build([
            { id: 'n', dayPattern: 'weekday', startDate: null },
            { id: 'a', dayPattern: 'weekday', startDate: '2026-03-14' },
        ]);
        expect((await reader.read('a')).previous).toBeNull();
        expect((await reader.read('n')).previous).toBeNull();
    });

    it('新旧とも cancellable の子を calendarIds に含める（本体が先）', async () => {
        const { reader, findChildCalendarIds } = build(regulars, {
            wd2027: ['n1', 'n2'],
            wd2026: ['o1'],
        });
        const scope = await reader.read('wd2027');
        expect(scope.calendarIds).toEqual(['wd2027', 'n1', 'n2']);
        expect(scope.previous?.calendarIds).toEqual(['wd2026', 'o1']);
        expect(findChildCalendarIds).toHaveBeenCalledWith(
            { parentCalendarId: 'wd2027', kinds: ['cancellable'] },
            undefined,
        );
        expect(findChildCalendarIds).toHaveBeenCalledWith(
            { parentCalendarId: 'wd2026', kinds: ['cancellable'] },
            undefined,
        );
    });

    it.each(['special1', 'child1', 'missing', 'other1'])(
        '一覧に無い id・other の %s は UseCaseError',
        async (id) => {
            const { reader } = build();
            await expect(reader.read(id)).rejects.toThrow(UseCaseError);
            await expect(reader.read(id)).rejects.toThrow(
                '平日か土休日の定期ダイヤではないので、前のダイヤと比べられません',
            );
        },
    );

    it('manager を渡すと、すべての query に同じ manager を渡す', async () => {
        const manager = {} as EntityManager;
        const { reader, findRegularsForRevision, findChildCalendarIds } =
            build();
        await reader.read('wd2027', manager);
        expect(findRegularsForRevision).toHaveBeenCalledWith(manager);
        expect(findChildCalendarIds).toHaveBeenCalledTimes(2);
        for (const call of findChildCalendarIds.mock.calls) {
            expect(call[1]).toBe(manager);
        }
    });
});
