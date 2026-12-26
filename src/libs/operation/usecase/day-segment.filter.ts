import { Injectable } from '@nestjs/common';
import type { ItinerarySegment } from '../domain/itinerary-link-rule.domain.js';
import {
    filterItemsForDay,
    filterSegmentsForDay,
} from '../domain/special-day-segments.js';
import type { DailyTimetable } from '../../calendar/usecase/daily-timetable.reader.js';
import type { DayRule } from '../../calendar/domain/special-day.js';
import { SpecialDayReader } from '../../calendar/usecase/special-day.reader.js';

/**
 * 日付から、その日の区間に当てる「ほかの臨時の列車を外す」決まりを選んで絞る。
 * date で区間を読む口は、読んだあとここを通す（ADR-0032）。
 */
@Injectable()
export class DaySegmentFilter {
    constructor(private readonly specialDayReader: SpecialDayReader) {}

    async apply(
        segments: ItinerarySegment[],
        daily: Pick<DailyTimetable, 'specialCalendarIds'>,
    ): Promise<ItinerarySegment[]> {
        // 区間は filterSegmentsForDay を通す（臨時の日は、置き換えた列車へのつながりを写しへ付け替える）
        const rule = await this.resolveRule(daily);
        switch (rule.kind) {
            case 'unfiltered':
                return segments;
            case 'special':
                return filterSegmentsForDay(segments, rule.scope);
            case 'regular':
                return filterSegmentsForDay(segments, null);
        }
    }

    /**
     * 区間でない行（運用の列車 tripOperationLists など）にも同じ決まりを当てる。
     * toSegment で行を区間に写すだけで、どの決まりを当てるかの判断は apply と同じ。
     */
    async applyTo<T>(
        items: T[],
        daily: Pick<DailyTimetable, 'specialCalendarIds'>,
        toSegment: (item: T) => ItinerarySegment,
    ): Promise<T[]> {
        return this.applyRule(items, await this.resolveRule(daily), toSegment);
    }

    /**
     * 先に resolveRule で選んだ決まりで絞る。同じ日の行をいくつもの塊に分けて絞るとき
     * （運用ごとの列車など）に、塊ごとに臨時ダイヤを読み直さないために使う。
     */
    applyRule<T>(
        items: T[],
        rule: DayRule,
        toSegment: (item: T) => ItinerarySegment,
    ): T[] {
        switch (rule.kind) {
            case 'unfiltered':
                return items;
            case 'special':
                return filterItemsForDay(items, rule.scope, toSegment);
            case 'regular':
                return filterItemsForDay(items, null, toSegment);
        }
    }

    /**
     * 日付から、その日の絞り方を選ぶ（決まりを選ぶのはここ 1 か所）。
     * 臨時が当たっていない日は定期の日、1 つならその臨時の日。
     * 2 つ以上当たる日は絞らない。運用の取得（findManyActive）は scope なしで運用を取るだけで、
     * どの臨時の日の決まりに揃えるかが決まっていないため、今までの結果を変えない。
     */
    async resolveRule(
        daily: Pick<DailyTimetable, 'specialCalendarIds'>,
    ): Promise<DayRule> {
        const { specialCalendarIds } = daily;
        if (specialCalendarIds.length === 0) return { kind: 'regular' };
        if (specialCalendarIds.length > 1) return { kind: 'unfiltered' };
        const source = await this.specialDayReader.load(specialCalendarIds[0]);
        return {
            kind: 'special',
            scope: {
                specialCalendarId: source.id,
                cancelledCalendarIds: source.cancelledCalendarIds,
            },
        };
    }
}
