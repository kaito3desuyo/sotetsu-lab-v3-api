import { resolveCalendarKind } from './calendar-kind.js';

describe('resolveCalendarKind', () => {
    it.each([
        [{ hasSpecialSetting: false, parentCount: 0 }, 'regular'],
        [{ hasSpecialSetting: true, parentCount: 2 }, 'special'],
        [{ hasSpecialSetting: true, parentCount: 0 }, 'special'],
        [{ hasSpecialSetting: false, parentCount: 1 }, 'cancellable'],
    ])('%o は %s', (params, expected) => {
        expect(resolveCalendarKind(params)).toBe(expected);
    });
});
