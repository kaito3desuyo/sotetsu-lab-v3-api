import {
    CASE_CALENDARS,
    TRIP_CASES,
} from './special-day-trip-cases.fixture-spec.js';
import type { ItinerarySegment } from './itinerary-link-rule.domain.js';
import {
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
