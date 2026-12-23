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
    /** その列車が載る運用の id（重複なし・昇順。無ければ空） */
    operationIds: string[];
    /** 停車駅で絞ったときの、その駅の日数と時刻（発車があれば発車、無ければ到着）。絞らないときは null */
    stationDays: number | null;
    stationTime: string | null; // 'HH:mm:ss'
}
