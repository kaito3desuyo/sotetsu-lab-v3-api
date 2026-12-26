import { Injectable } from '@nestjs/common';
import { RevisionDismissedTripQuery } from '../../calendar/infrastructure/queries/revision-dismissed-trip.query.js';
import { RevisionScopeReader } from '../../calendar/usecase/revision-scope.reader.js';
import { compareRevision } from '../domain/revision-comparison.js';
import { RevisionTripQuery } from '../infrastructure/queries/revision-trip.query.js';
import { TripSummaryQuery } from '../infrastructure/queries/trip-summary.query.js';
import type {
    RevisionComparisonDto,
    RevisionComparisonGroupDto,
} from './dtos/revision-comparison.dto.js';
import type { TripSummaryDto } from './dtos/trip-summary.dto.js';

@Injectable()
export class RevisionComparisonV3Service {
    constructor(
        private readonly revisionScopeReader: RevisionScopeReader,
        private readonly revisionTripQuery: RevisionTripQuery,
        private readonly revisionDismissedTripQuery: RevisionDismissedTripQuery,
        private readonly tripSummaryQuery: TripSummaryQuery,
    ) {}

    /** 前のダイヤの列車ごとに、新しいダイヤの相手と状態を返す。共有キャッシュには載せない */
    async find(params: {
        calendarId: string;
        tripDirection: number;
    }): Promise<RevisionComparisonDto> {
        const { calendarId, tripDirection } = params;
        const scope = await this.revisionScopeReader.read(calendarId);
        if (!scope.previous) {
            return {
                calendarId,
                previousCalendar: null,
                groups: [],
                addedTrips: [],
            };
        }

        // 接続が 1 本なので順に読む。向きは渡さない（1 つのグループに両方の向きの列車が混ざる）
        const previous = await this.revisionTripQuery.findMany({
            calendarIds: scope.previous.calendarIds,
        });
        const current = await this.revisionTripQuery.findMany({
            calendarIds: scope.calendarIds,
        });
        const dismissedTripIds = new Set(
            await this.revisionDismissedTripQuery.findTripIds(calendarId),
        );
        const summaries = new Map<string, TripSummaryDto>(
            (
                await this.tripSummaryQuery.findManyByCalendarIds({
                    calendarIds: [
                        ...scope.previous.calendarIds,
                        ...scope.calendarIds,
                    ],
                })
            ).map((summary) => [summary.tripId, summary]),
        );

        const result = compareRevision({ previous, current, dismissedTripIds });

        const groups: RevisionComparisonGroupDto[] = [];
        for (const group of result.groups) {
            if (group.tripDirection !== tripDirection) continue;
            // 2 回の読み取りの間に列車が消えると summary が無い。その組は外す
            const trips: RevisionComparisonGroupDto['trips'] = [];
            for (const pairing of group.trips) {
                const prev = summaries.get(pairing.previousTripId);
                if (!prev) continue;
                const cur = pairing.currentTripId
                    ? summaries.get(pairing.currentTripId)
                    : undefined;
                trips.push({
                    previous: prev,
                    current: cur ?? null,
                    isSame: cur ? pairing.isSame : null,
                    dismissed: pairing.dismissed,
                });
            }
            if (trips.length === 0) continue;
            groups.push({
                tripBlockId: group.tripBlockId,
                status: group.status,
                trips,
            });
        }

        const addedTrips: TripSummaryDto[] = [];
        for (const tripId of result.addedTripIds) {
            const summary = summaries.get(tripId);
            if (summary && summary.tripDirection === tripDirection) {
                addedTrips.push(summary);
            }
        }

        return {
            calendarId,
            previousCalendar: {
                calendarId: scope.previous.calendarId,
                startDate: scope.previous.startDate,
            },
            groups,
            addedTrips,
        };
    }
}
