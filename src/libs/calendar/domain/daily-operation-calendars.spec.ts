import { describe, expect, it } from 'vitest';
import {
    resolveDailyOperationCalendarIds,
    type ActiveCalendarSummary,
} from './daily-operation-calendars.js';

const regular = (id: string): ActiveCalendarSummary => ({
    id,
    kind: 'regular',
    parentCalendarIds: [],
    operationMode: null,
});

const special = (
    id: string,
    parentCalendarIds: string[],
    operationMode: 'replace' | 'append' | 'none',
): ActiveCalendarSummary => ({
    id,
    kind: 'special',
    parentCalendarIds,
    operationMode,
});

const cancellable = (
    id: string,
    parentCalendarIds: string[],
): ActiveCalendarSummary => ({
    id,
    kind: 'cancellable',
    parentCalendarIds,
    operationMode: null,
});

describe('resolveDailyOperationCalendarIds', () => {
    it('定期 R だけなら [R]', () => {
        expect(resolveDailyOperationCalendarIds([regular('R')])).toEqual(['R']);
    });

    it('定期 R＋replace の臨時 S（親 R）なら [S]', () => {
        expect(
            resolveDailyOperationCalendarIds([
                regular('R'),
                special('S', ['R'], 'replace'),
            ]),
        ).toEqual(['S']);
    });

    it('定期 R＋append の臨時 A（親 R）なら [A, R] を昇順で', () => {
        expect(
            resolveDailyOperationCalendarIds([
                regular('R'),
                special('A', ['R'], 'append'),
            ]),
        ).toEqual(['A', 'R']);
    });

    it('定期 R＋none の臨時 N（親 R）なら [R]', () => {
        expect(
            resolveDailyOperationCalendarIds([
                regular('R'),
                special('N', ['R'], 'none'),
            ]),
        ).toEqual(['R']);
    });

    it('定期 R＋運休日つき C（親 R）なら [R]', () => {
        expect(
            resolveDailyOperationCalendarIds([
                regular('R'),
                cancellable('C', ['R']),
            ]),
        ).toEqual(['R']);
    });

    it('定期 R1・R2＋replace の臨時 S（親 R1）なら R1 の代わりに S、R2 はそのまま', () => {
        expect(
            resolveDailyOperationCalendarIds([
                regular('R1'),
                regular('R2'),
                special('S', ['R1'], 'replace'),
            ]),
        ).toEqual(['R2', 'S']);
    });

    it('replace の臨時 S が有効で親 R が有効でなければ [S]（親が無くても臨時の運用は使う）', () => {
        expect(
            resolveDailyOperationCalendarIds([special('S', ['R'], 'replace')]),
        ).toEqual(['S']);
    });

    it('同じ親を持つ replace の臨時が 2 つ・定期が 2 回入っていても、重ならず昇順で返す', () => {
        expect(
            resolveDailyOperationCalendarIds([
                regular('R'),
                regular('R'),
                special('S2', ['R'], 'replace'),
                special('S1', ['R'], 'replace'),
            ]),
        ).toEqual(['S1', 'S2']);
    });

    it('空なら []', () => {
        expect(resolveDailyOperationCalendarIds([])).toEqual([]);
    });
});
