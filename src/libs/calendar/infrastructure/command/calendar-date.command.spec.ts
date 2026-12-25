import type { EntityManager } from 'typeorm';
import { CalendarDateCommand } from './calendar-date.command.js';

function fakeManager(rows: { date: string; memo: string | null }[] = []) {
    const qb: Record<string, ReturnType<typeof vi.fn>> = {};
    for (const m of [
        'update',
        'set',
        'where',
        'andWhere',
        'select',
        'orderBy',
    ]) {
        qb[m] = vi.fn(() => qb);
    }
    qb.getMany = vi.fn(async () => rows);
    qb.execute = vi.fn(async () => ({}));
    const raw = { createQueryBuilder: vi.fn(() => qb) };
    return { manager: raw as unknown as EntityManager, qb, raw };
}

describe('CalendarDateCommand（メモをまとめて書く）', () => {
    const command = new CalendarDateCommand();

    it('setMemos は memo の値ごとに 1 本の UPDATE', async () => {
        const f = fakeManager();
        await command.setMemos(f.manager, 'cal', [
            { date: '2027-04-29', memo: '昭和の日' },
            { date: '2027-05-03', memo: '憲法記念日' },
            { date: '2027-05-04', memo: '昭和の日' },
        ]);

        expect(f.qb.execute).toHaveBeenCalledTimes(2);
        expect(f.qb.set).toHaveBeenCalledWith({ memo: '昭和の日' });
        expect(f.qb.set).toHaveBeenCalledWith({ memo: '憲法記念日' });
        expect(f.qb.andWhere).toHaveBeenCalledWith('date IN (:...dates)', {
            dates: ['2027-04-29', '2027-05-04'],
        });
    });

    it('setMemos は空なら問い合わせない', async () => {
        const f = fakeManager();
        await command.setMemos(f.manager, 'cal', []);
        expect(f.raw.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('copyMemos は元の行を 1 本で読み、memo が null でない日だけ書く', async () => {
        const f = fakeManager([
            { date: '2027-04-29', memo: '昭和の日' },
            { date: '2027-05-03', memo: null },
        ]);
        await command.copyMemos(f.manager, {
            fromCalendarId: 'from',
            toCalendarId: 'to',
            dates: ['2027-04-29', '2027-05-03'],
        });

        expect(f.qb.getMany).toHaveBeenCalledTimes(1);
        expect(f.qb.execute).toHaveBeenCalledTimes(1);
        expect(f.qb.set).toHaveBeenCalledWith({ memo: '昭和の日' });
        expect(f.qb.where).toHaveBeenCalledWith('calendar_id = :calendarId', {
            calendarId: 'to',
        });
    });

    it('copyMemos は日が空なら問い合わせない', async () => {
        const f = fakeManager();
        await command.copyMemos(f.manager, {
            fromCalendarId: 'from',
            toCalendarId: 'to',
            dates: [],
        });
        expect(f.raw.createQueryBuilder).not.toHaveBeenCalled();
    });
});
