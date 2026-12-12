import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { SpecialTimetableDetailsDto } from '../../usecase/dtos/special-timetable-details.dto.js';
import { CalendarCancellationSourceModel } from '../models/calendar-cancellation-source.model.js';
import { CalendarDateModel } from '../models/calendar-date.model.js';
import { CalendarParentModel } from '../models/calendar-parent.model.js';
import { CalendarSpecialSettingModel } from '../models/calendar-special-setting.model.js';
import { CalendarModel } from '../models/calendar.model.js';

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
    const list = map.get(key) ?? [];
    list.push(value);
    map.set(key, list);
}

/** 臨時ダイヤ（calendar_special_settings を持つカレンダー）の読み取り */
@Injectable()
export class SpecialTimetableQuery {
    constructor(
        @InjectRepository(CalendarModel)
        private readonly calendarRepository: Repository<CalendarModel>,
    ) {}

    async findOneById(id: string): Promise<SpecialTimetableDetailsDto | null> {
        const [dto] = await this.#find({ id });
        return dto ?? null;
    }

    /** `parentCalendarId` があれば、その定期を親に持つ臨時だけ */
    async findMany(params: {
        parentCalendarId?: string;
    }): Promise<SpecialTimetableDetailsDto[]> {
        return this.#find({ parentCalendarId: params.parentCalendarId });
    }

    async #find(filter: {
        id?: string;
        parentCalendarId?: string;
    }): Promise<SpecialTimetableDetailsDto[]> {
        const calendarQb = this.calendarRepository
            .createQueryBuilder('c')
            .innerJoin(
                CalendarSpecialSettingModel,
                'cs',
                'cs.calendarId = c.id',
            );
        if (filter.id) {
            calendarQb.andWhere('c.id = :id', { id: filter.id });
        }
        if (filter.parentCalendarId) {
            calendarQb.andWhere(
                (qb) =>
                    `EXISTS ${qb
                        .subQuery()
                        .select('1')
                        .from(CalendarParentModel, 'p')
                        .where('p.calendarId = c.id')
                        .andWhere('p.parentCalendarId = :parentCalendarId')
                        .getQuery()}`,
                { parentCalendarId: filter.parentCalendarId },
            );
        }
        const calendars = await calendarQb
            .orderBy('c.startDate', 'ASC')
            .addOrderBy('c.calendarName', 'ASC')
            .addOrderBy('c.id', 'ASC')
            .getMany();
        if (calendars.length === 0) {
            return [];
        }
        const ids = calendars.map((c) => c.id);
        const { manager } = this.calendarRepository;

        // 同じ接続で同時に流さず、順に読む
        const settings = await manager
            .createQueryBuilder(CalendarSpecialSettingModel, 'cs')
            .where('cs.calendarId IN (:...ids)', { ids })
            .getMany();
        const parents = await manager
            .createQueryBuilder(CalendarParentModel, 'cp')
            .where('cp.calendarId IN (:...ids)', { ids })
            .orderBy('cp.parentCalendarId', 'ASC')
            .getMany();
        const dates = await manager
            .createQueryBuilder(CalendarDateModel, 'cd')
            .where('cd.calendarId IN (:...ids)', { ids })
            .andWhere('cd.exceptionType = :type', { type: 1 })
            .orderBy('cd.date', 'ASC')
            .getMany();
        const trips = await manager
            .createQueryBuilder(TripModel, 't')
            .innerJoin(
                CalendarCancellationSourceModel,
                'cc',
                'cc.cancellableCalendarId = t.calendarId',
            )
            .select('t.id', 'tripId')
            .addSelect('cc.specialCalendarId', 'specialId')
            .where('cc.specialCalendarId IN (:...ids)', { ids })
            .orderBy('t.id', 'ASC')
            .getRawMany<{ tripId: string; specialId: string }>();

        const parentsBy = new Map<string, string[]>();
        for (const p of parents)
            push(parentsBy, p.calendarId, p.parentCalendarId);
        const datesBy = new Map<string, string[]>();
        for (const d of dates) push(datesBy, d.calendarId, d.date);
        const tripsBy = new Map<string, string[]>();
        for (const t of trips) push(tripsBy, t.specialId, t.tripId);

        return calendars.flatMap((c) => {
            const setting = settings.find((s) => s.calendarId === c.id);
            if (!setting) return [];
            return [
                {
                    id: c.id,
                    serviceId: c.serviceId,
                    calendarName: c.calendarName,
                    startDate: c.startDate,
                    endDate: c.endDate,
                    parentCalendarIds: parentsBy.get(c.id) ?? [],
                    operationMode: setting.operationMode,
                    operatingDates: datesBy.get(c.id) ?? [],
                    replacedTripIds: tripsBy.get(c.id) ?? [],
                },
            ];
        });
    }
}
