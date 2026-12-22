import { describe, expect, it } from 'vitest';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import type { OperationMode } from './calendar-kind.js';
import {
    resolveSpecialDay,
    specialDayOperationCalendarIds,
    type SpecialDaySource,
} from './special-day.js';

const source = (
    operationMode: OperationMode | null,
    parentCalendarIds: string[],
    overrides: Partial<SpecialDaySource> = {},
): SpecialDaySource => ({
    id: 'S',
    kind: 'special',
    parentCalendarIds,
    operationMode,
    cancelledCalendarIds: ['X1', 'X2'],
    ...overrides,
});

describe('resolveSpecialDay', () => {
    it('追加・親 P・calendarId が P なら [P, S]', () => {
        expect(resolveSpecialDay(source('append', ['P']), 'P')).toEqual({
            operationCalendarIds: ['P', 'S'],
            tripScope: {
                specialCalendarId: 'S',
                cancelledCalendarIds: ['X1', 'X2'],
            },
        });
    });

    it('追加・親 P と Q・calendarId が Q なら [Q, S]', () => {
        expect(
            resolveSpecialDay(source('append', ['P', 'Q']), 'Q')
                .operationCalendarIds,
        ).toEqual(['Q', 'S']);
    });

    it('追加・親 P と Q・calendarId が S なら 422', () => {
        expect(() =>
            resolveSpecialDay(source('append', ['P', 'Q']), 'S'),
        ).toThrow(UseCaseError);
        expect(() =>
            resolveSpecialDay(source('append', ['P', 'Q']), 'S'),
        ).toThrow(
            '親を 1 つに決められません。親のダイヤを calendarId に指定してください',
        );
    });

    it('運用なし・親が 0 件・calendarId が S なら 422（親が 1 つでないとき）', () => {
        expect(() => resolveSpecialDay(source('none', []), 'S')).toThrow(
            '親を 1 つに決められません。親のダイヤを calendarId に指定してください',
        );
    });

    it('422 の context に calendarId と specialCalendarId を持つ', () => {
        const caught = (fn: () => unknown): UseCaseError => {
            try {
                fn();
            } catch (e) {
                return e as UseCaseError;
            }
            throw new Error('投げられなかった');
        };
        const expected = { calendarId: 'X', specialCalendarId: 'S' };
        expect(
            caught(() => resolveSpecialDay(source('append', ['P']), 'X'))
                .context,
        ).toEqual(expected);
        expect(
            caught(() =>
                resolveSpecialDay(
                    source(null, ['P'], { kind: 'regular' }),
                    'X',
                ),
            ).context,
        ).toEqual(expected);
    });

    it('追加・親 P・calendarId が S なら [P, S]', () => {
        expect(
            resolveSpecialDay(source('append', ['P']), 'S')
                .operationCalendarIds,
        ).toEqual(['P', 'S']);
    });

    it('運用なし・親 P・calendarId が P なら [P]', () => {
        expect(
            resolveSpecialDay(source('none', ['P']), 'P').operationCalendarIds,
        ).toEqual(['P']);
    });

    it('置き換え・親 P・calendarId が P でも S でも [S]', () => {
        expect(
            resolveSpecialDay(source('replace', ['P']), 'P')
                .operationCalendarIds,
        ).toEqual(['S']);
        expect(
            resolveSpecialDay(source('replace', ['P']), 'S')
                .operationCalendarIds,
        ).toEqual(['S']);
    });

    it('calendarId が S でも親でもなければ 422', () => {
        expect(() => resolveSpecialDay(source('append', ['P']), 'X')).toThrow(
            UseCaseError,
        );
        expect(() => resolveSpecialDay(source('replace', ['P']), 'X')).toThrow(
            UseCaseError,
        );
    });

    it.each(['regular', 'cancellable'] as const)(
        'kind が %s なら 422',
        (kind) => {
            expect(() =>
                resolveSpecialDay(source(null, ['P'], { kind }), 'P'),
            ).toThrow(UseCaseError);
        },
    );
});

describe('specialDayOperationCalendarIds', () => {
    it('追加・親 P と Q なら [P, Q, S]', () => {
        expect(
            specialDayOperationCalendarIds(source('append', ['P', 'Q'])),
        ).toEqual(['P', 'Q', 'S']);
    });

    it('運用なしなら親だけ', () => {
        expect(
            specialDayOperationCalendarIds(source('none', ['Q', 'P'])),
        ).toEqual(['P', 'Q']);
    });

    it('置き換えなら [S]', () => {
        expect(
            specialDayOperationCalendarIds(source('replace', ['P', 'Q'])),
        ).toEqual(['S']);
    });

    it('kind が special でなければ 422', () => {
        expect(() =>
            specialDayOperationCalendarIds(
                source(null, [], { kind: 'regular' }),
            ),
        ).toThrow(UseCaseError);
    });
});
