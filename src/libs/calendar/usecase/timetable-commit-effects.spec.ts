import { Logger } from '@nestjs/common';
import { TimetableCommitEffects } from './timetable-commit-effects.js';
import type { TimetableChanges } from '../domain/timetable-policy.domain.js';

const changes: TimetableChanges = {
    saved: [],
    deleted: [],
    tripMoves: [],
    touchedCalendarIds: ['AAA', 'bbb'],
};

describe('TimetableCommitEffects', () => {
    function make() {
        const cdn = { invalidate: vi.fn(async () => true) };
        const shared = {
            invalidateAfterWrite: vi.fn(async () => new Map<string, number>()),
            forgetWrite: vi.fn(async () => undefined),
        };
        const socket = { send: vi.fn(async () => undefined) };
        const effects = new TimetableCommitEffects(
            cdn as never,
            shared as never,
            socket as never,
        );
        return { cdn, shared, socket, effects };
    }

    it('calendar タグと過ぎた日の sighting-date タグで CDN と共有キャッシュを捨て、socket に送る', async () => {
        const { cdn, shared, socket, effects } = make();

        await effects.afterCommit(changes, {
            pastDates: ['2020-01-01', '2999-01-01'],
        });

        const tags = [
            'calendar:aaa',
            'calendar:bbb',
            'sighting-date:2020-01-01',
        ];
        expect(cdn.invalidate).toHaveBeenCalledWith({ tags });
        expect(shared.invalidateAfterWrite).toHaveBeenCalledWith(
            expect.objectContaining({ tags }),
        );
        expect(socket.send).toHaveBeenCalledWith({ type: 'timetable' });
    });

    it('どれかが reject しても reject しない', async () => {
        const { cdn, shared, socket, effects } = make();
        vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        cdn.invalidate.mockRejectedValue(new Error('cdn'));
        shared.invalidateAfterWrite.mockRejectedValue(new Error('shared'));
        socket.send.mockRejectedValue(new Error('socket'));

        await expect(effects.afterCommit(changes)).resolves.toBeUndefined();
        expect(cdn.invalidate).toHaveBeenCalledWith({
            tags: ['calendar:aaa', 'calendar:bbb'],
        });
    });
});
