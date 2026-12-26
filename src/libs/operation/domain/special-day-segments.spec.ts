import {
    CASE_CALENDARS,
    TRIP_CASES,
} from './special-day-trip-cases.fixture-spec.js';
import type { ItinerarySegment } from './itinerary-link-rule.domain.js';
import {
    filterItemsForDay,
    filterSegmentsForDay,
    filterSegmentsForRegularDay,
    filterSegmentsForSpecialDay,
} from './special-day-segments.js';

const scope = { specialCalendarId: 'S', cancelledCalendarIds: ['C1'] };

const seg = (
    id: string,
    operationCalendarId: string,
    tripCalendarId: string | null,
    tripCalendarSpecial = false,
): ItinerarySegment => ({
    id,
    tripId: `t-${id}`,
    tripBlockId: `b-${id}`,
    operationId: `o-${operationCalendarId}`,
    operationNumber: '11',
    startStationId: 'a',
    endStationId: 'b',
    startSeconds: 0,
    endSeconds: 1,
    nextTripOperationListId: null,
    operationCalendarId,
    tripCalendarId,
    tripCalendarSpecial,
});

const ids = (segments: ItinerarySegment[]) => segments.map((s) => s.id);

describe('filterSegmentsForSpecialDay', () => {
    it('親 P の運用では、P・S・ダイヤなし・運休日なしの C2 の列車が残り、別の臨時 T と S が運休させる C1 は外れる', () => {
        const segments = [
            seg('p', 'P', 'P'),
            seg('s', 'P', 'S', true),
            seg('n', 'P', null),
            seg('c2', 'P', 'C2'),
            seg('t', 'P', 'T', true),
            seg('c1', 'P', 'C1'),
        ];
        expect(ids(filterSegmentsForSpecialDay(segments, scope))).toEqual([
            'p',
            's',
            'n',
            'c2',
        ]);
    });

    it('S の運用では、S・C1 の列車が残り、別の臨時 T は外れる', () => {
        const segments = [
            seg('s', 'S', 'S', true),
            seg('c1', 'S', 'C1'),
            seg('t', 'S', 'T', true),
        ];
        expect(ids(filterSegmentsForSpecialDay(segments, scope))).toEqual([
            's',
            'c1',
        ]);
    });

    it('運用のダイヤ・臨時かどうかが無い区間は残す', () => {
        const bare = { ...seg('x', 'P', 'T', true) };
        delete bare.operationCalendarId;
        const bare2 = { ...seg('y', 'P', 'T') };
        delete bare2.tripCalendarSpecial;
        expect(ids(filterSegmentsForSpecialDay([bare, bare2], scope))).toEqual([
            'x',
            'y',
        ]);
    });
});

describe('filterSegmentsForRegularDay', () => {
    it('列車のダイヤが臨時で、運用のダイヤと違う区間だけを外す', () => {
        const segments = [
            seg('p', 'P', 'P'),
            seg('n', 'P', null),
            seg('own', 'S', 'S', true),
            seg('t', 'P', 'T', true),
            seg('c1', 'P', 'C1'),
        ];
        expect(ids(filterSegmentsForRegularDay(segments))).toEqual([
            'p',
            'n',
            'own',
            'c1',
        ]);
    });

    it('運用のダイヤ・臨時かどうかが無い区間は残す', () => {
        const bare = { ...seg('x', 'P', 'T', true) };
        delete bare.operationCalendarId;
        const bare2 = { ...seg('y', 'P', 'T') };
        delete bare2.tripCalendarSpecial;
        expect(ids(filterSegmentsForRegularDay([bare, bare2]))).toEqual([
            'x',
            'y',
        ]);
    });
});

describe('filterSegmentsForDay', () => {
    it('scope が null なら定期の日、あれば臨時の日の決まりで絞る', () => {
        const segments = [seg('s', 'P', 'S', true), seg('c1', 'P', 'C1')];
        expect(ids(filterSegmentsForDay(segments, null))).toEqual(['c1']);
        expect(ids(filterSegmentsForDay(segments, scope))).toEqual(['s']);
    });

    describe('一覧の SQL と共通の例', () => {
        it.each(TRIP_CASES)('$name', (c) => {
            const segment = seg(
                'x',
                c.operationCalendarId,
                c.tripCalendarId,
                c.tripCalendarId !== null &&
                    (CASE_CALENDARS.special as readonly string[]).includes(
                        c.tripCalendarId,
                    ),
            );
            expect(filterSegmentsForDay([segment], c.scope).length === 1).toBe(
                c.kept,
            );
        });
    });
});

describe('filterSegmentsForSpecialDay: 置き換えた列車へのつながりを写しへ引き継ぐ', () => {
    /** 運番 P の区間。駅 x・時刻 100 に出る（写しは同じ駅・同じ時刻に出る） */
    const at = (
        id: string,
        tripCalendarId: string,
        p: Partial<ItinerarySegment> = {},
    ): ItinerarySegment => ({
        ...seg(id, 'P', tripCalendarId, tripCalendarId === 'S'),
        startStationId: 'x',
        startSeconds: 100,
        ...p,
    });
    const prev = (next: string, p: Partial<ItinerarySegment> = {}) =>
        at('a', 'P', {
            startStationId: 'y',
            startSeconds: 0,
            endStationId: 'x',
            nextTripOperationListId: next,
            ...p,
        });
    const nextOf = (segments: ItinerarySegment[], id: string) =>
        segments.find((s) => s.id === id)?.nextTripOperationListId;

    it('運休させた定期の区間を「次」に指していたら、同じ運番・駅・時刻に出る S の写しへ付け替える', () => {
        const kept = filterSegmentsForSpecialDay(
            [prev('r'), at('r', 'C1'), at('s', 'S')],
            scope,
        );
        expect(ids(kept)).toEqual(['a', 's']);
        expect(nextOf(kept, 'a')).toBe('s');
    });

    it('元の区間の値は書き換えない（定期の日は今までどおり定期の区間へつながる）', () => {
        const a = prev('r');
        filterSegmentsForSpecialDay([a, at('r', 'C1'), at('s', 'S')], scope);
        expect(a.nextTripOperationListId).toBe('r');
    });

    it('写しの時刻や駅が違う・運番が違うなら付け替えない', () => {
        for (const copy of [
            at('s', 'S', { startSeconds: 160 }),
            at('s', 'S', { startStationId: 'z' }),
            at('s', 'S', { operationId: 'o-other' }),
        ]) {
            const kept = filterSegmentsForSpecialDay(
                [prev('r'), at('r', 'C1'), copy],
                scope,
            );
            expect(nextOf(kept, 'a')).toBe('r');
        }
    });

    it('写しの候補が 2 つあるなら、どちらとも決めずに付け替えない', () => {
        const kept = filterSegmentsForSpecialDay(
            [prev('r'), at('r', 'C1'), at('s1', 'S'), at('s2', 'S')],
            scope,
        );
        expect(nextOf(kept, 'a')).toBe('r');
    });

    it('写しがすでにほかの区間の「次」なら付け替えない（行き元を 2 つにしない）', () => {
        const kept = filterSegmentsForSpecialDay(
            [
                prev('r'),
                at('r', 'C1'),
                at('s', 'S'),
                at('b', 'S', { startSeconds: 0, nextTripOperationListId: 's' }),
            ],
            scope,
        );
        expect(nextOf(kept, 'a')).toBe('r');
    });

    it('運休でなく別の臨時だから外れた区間は、付け替えの対象にしない', () => {
        const kept = filterSegmentsForSpecialDay(
            [
                prev('t'),
                at('t', 'T', { tripCalendarSpecial: true }),
                at('s', 'S'),
            ],
            scope,
        );
        expect(nextOf(kept, 'a')).toBe('t');
    });

    it('filterItemsForDay は付け替えた区間の行も落とさず、元の行を返す', () => {
        const items = [prev('r'), at('r', 'C1'), at('s', 'S')].map(
            (segment) => ({
                segment,
            }),
        );
        const kept = filterItemsForDay(items, scope, (item) => item.segment);
        expect(kept.map((item) => item.segment.id)).toEqual(['a', 's']);
        expect(kept[0]).toBe(items[0]);
    });
});
