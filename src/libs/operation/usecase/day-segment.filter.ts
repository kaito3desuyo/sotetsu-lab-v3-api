import { Injectable } from '@nestjs/common';
import type { ItinerarySegment } from '../domain/itinerary-link-rule.domain.js';
import { filterSegmentsForDay } from '../domain/special-day-segments.js';
import type { DailyTimetable } from '../../calendar/usecase/daily-timetable.reader.js';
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
        const { specialCalendarIds } = daily;
        // 臨時が当たっていない日は定期の日の決まり
        if (specialCalendarIds.length === 0) {
            return filterSegmentsForDay(segments, null);
        }
        // 臨時が 2 つ以上当たる日は絞らない。運用の取得（findManyActive）は scope なしで運用を取るだけで、
        // どの臨時の日の決まりに揃えるかが決まっていないため、今までの結果を変えない
        if (specialCalendarIds.length > 1) return segments;
        const source = await this.specialDayReader.load(specialCalendarIds[0]);
        return filterSegmentsForDay(segments, {
            specialCalendarId: source.id,
            cancelledCalendarIds: source.cancelledCalendarIds,
        });
    }
}
