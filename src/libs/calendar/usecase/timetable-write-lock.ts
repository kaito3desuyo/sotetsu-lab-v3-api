import type { EntityManager } from 'typeorm';

/**
 * 臨時ダイヤ・運行日例外の書き込みを 1 本ずつにする（ADR-0025）。
 * 日をまたぐ検査（置き換えの重なり・運用番号の重なり）は親の違う書き込みどうしでも競るので、
 * 定期の行の FOR UPDATE だけでは足りない。
 * 書き込みのトランザクションの最初の文で呼ぶ（FOR UPDATE より前）。コミットかロールバックで外れる。
 */
export async function lockTimetableWrites(
    manager: EntityManager,
): Promise<void> {
    await manager.query(
        "SELECT pg_advisory_xact_lock(hashtext('timetable-write'))",
    );
}
