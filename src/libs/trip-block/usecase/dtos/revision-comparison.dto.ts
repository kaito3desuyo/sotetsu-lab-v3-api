import type { RevisionGroupStatus } from '../../domain/revision-comparison.js';
import type { TripSummaryDto } from './trip-summary.dto.js';

export interface RevisionComparisonTripDto {
    previous: TripSummaryDto;
    current: TripSummaryDto | null;
    /** 相手が無ければ null */
    isSame: boolean | null;
    dismissed: boolean;
}

export interface RevisionComparisonGroupDto {
    /** 前のダイヤのグループ */
    tripBlockId: string;
    status: RevisionGroupStatus;
    trips: RevisionComparisonTripDto[];
}

export interface RevisionComparisonDto {
    calendarId: string;
    previousCalendar: { calendarId: string; startDate: string } | null;
    groups: RevisionComparisonGroupDto[];
    /** 前のダイヤに相手の無い列車 */
    addedTrips: TripSummaryDto[];
}
