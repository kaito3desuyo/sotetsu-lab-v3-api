import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { RevisionDismissedTripCommand } from '../infrastructure/command/revision-dismissed-trip.command.js';
import { RevisionDismissedTripQuery } from '../infrastructure/queries/revision-dismissed-trip.query.js';
import { RevisionScopeReader } from './revision-scope.reader.js';
import { lockTimetableWrites } from './timetable-write-lock.js';

@Injectable()
export class RevisionDismissedTripsV3Service {
    constructor(
        private readonly dataSource: DataSource,
        private readonly revisionScopeReader: RevisionScopeReader,
        private readonly revisionDismissedTripQuery: RevisionDismissedTripQuery,
        private readonly revisionDismissedTripCommand: RevisionDismissedTripCommand,
    ) {}

    /**
     * 前のダイヤの列車に、対象外の印をつける・戻す。
     * 写し（copy）が印を読むのと同じ advisory lock の中で行うので、印と写しは行き違わない。
     * 接続は 1 本なので、読み書きはすべて manager で行う。
     * 同じ id が両方にあれば、先に消してから足すので印は残る。
     * 失効と socket への合図は、公開ページに影響しないので送らない
     */
    async update(
        calendarId: string,
        dto: { add: string[]; remove: string[] },
    ): Promise<void> {
        const add = [...new Set(dto.add)];
        const remove = [...new Set(dto.remove)];
        if (add.length === 0 && remove.length === 0) return;

        await this.dataSource.transaction(async (manager) => {
            await lockTimetableWrites(manager);

            if (add.length > 0) {
                const scope = await this.revisionScopeReader.read(
                    calendarId,
                    manager,
                );
                if (!scope.previous) {
                    throw new UseCaseError('前のダイヤがありません', {
                        calendarId,
                    });
                }
                const found = new Set(
                    await this.revisionDismissedTripQuery.findTripIdsInCalendars(
                        {
                            tripIds: add,
                            calendarIds: scope.previous.calendarIds,
                        },
                        manager,
                    ),
                );
                // 重なった id で件数が合わなくならないよう、集合で比べる
                const outside = add.filter((id) => !found.has(id));
                if (outside.length > 0) {
                    throw new UseCaseError(
                        '前のダイヤに無い列車は、対象外にできません',
                        { calendarId, tripIds: outside.join(',') },
                    );
                }
            }

            if (remove.length > 0) {
                await this.revisionDismissedTripCommand.remove(
                    manager,
                    calendarId,
                    remove,
                );
            }
            if (add.length > 0) {
                await this.revisionDismissedTripCommand.add(
                    manager,
                    calendarId,
                    add,
                );
            }
        });
    }
}
