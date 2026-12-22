/** 列車 1 本の要約（始発と終着だけ。途中の駅の時刻は持たない） */
export interface TripSummaryDto {
    tripId: string;
    tripNumber: string;
    tripBlockId: string;
    calendarId: string | null;
    tripDirection: number;
    tripClassId: string;
    tripClassName: string;
    tripClassColor: string;
    firstStationId: string | null;
    firstDays: number | null;
    firstTime: string | null; // 'HH:mm:ss'
    lastStationId: string | null;
    lastDays: number | null;
    lastTime: string | null;
    /** 同じ trip_block_id の列車の数 */
    groupSize: number;
}
