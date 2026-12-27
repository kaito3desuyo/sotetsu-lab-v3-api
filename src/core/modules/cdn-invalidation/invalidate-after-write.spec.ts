import {
    CDN_INVALIDATION_SKIP_MS,
    RECENTLY_WRITTEN_MS,
    invalidateAfterWrite,
} from './invalidate-after-write.js';

describe('invalidateAfterWrite', () => {
    const NOW = new Date('2027-02-01T00:00:00Z').getTime();
    const A = 'calendar:a';
    const B = 'calendar:b';
    const SIGHTING = 'sighting-date:2027-01-01';

    const make = (previous: [string, number][] = []) => ({
        cdnInvalidation: { invalidate: vi.fn(async () => true) },
        sharedCache: {
            invalidateAfterWrite: vi.fn(async () => new Map(previous)),
            forgetWrite: vi.fn(async () => undefined),
        },
    });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('画面を短く置く長さは、失効を省く長さより長い', () => {
        expect(RECENTLY_WRITTEN_MS).toBeGreaterThan(CDN_INVALIDATION_SKIP_MS);
    });

    it('初めての書き込みなら、共有キャッシュも CDN も捨てる', async () => {
        const deps = make();
        await invalidateAfterWrite({ ...deps, tags: [A] });
        expect(deps.sharedCache.invalidateAfterWrite).toHaveBeenCalledWith({
            tags: [A],
            now: NOW,
        });
        expect(deps.cdnInvalidation.invalidate).toHaveBeenCalledWith({
            tags: [A],
        });
        expect(deps.sharedCache.forgetWrite).not.toHaveBeenCalled();
    });

    it('前の書き込みから 30 分未満なら、共有キャッシュだけを捨てる', async () => {
        const deps = make([[A, NOW - CDN_INVALIDATION_SKIP_MS + 1]]);
        await invalidateAfterWrite({ ...deps, tags: [A] });
        expect(deps.sharedCache.invalidateAfterWrite).toHaveBeenCalledTimes(1);
        expect(deps.cdnInvalidation.invalidate).not.toHaveBeenCalled();
    });

    it('前の書き込みからちょうど 30 分なら、CDN も捨てる', async () => {
        const deps = make([[A, NOW - CDN_INVALIDATION_SKIP_MS]]);
        await invalidateAfterWrite({ ...deps, tags: [A] });
        expect(deps.cdnInvalidation.invalidate).toHaveBeenCalledTimes(1);
    });

    it('間があいたダイヤのタグと、目撃の日のタグだけを CDN から捨てる', async () => {
        const deps = make([
            [A, NOW - 1000],
            [SIGHTING, NOW - 1000],
        ]);
        await invalidateAfterWrite({ ...deps, tags: [A, B, SIGHTING] });
        expect(deps.cdnInvalidation.invalidate).toHaveBeenCalledWith({
            tags: [B, SIGHTING],
        });
    });

    it('CDN を捨てられなかったら書き込みの時刻を消し、次の書き込みで捨て直す', async () => {
        const deps = make();
        deps.cdnInvalidation.invalidate.mockResolvedValue(false);
        await invalidateAfterWrite({ ...deps, tags: [A, SIGHTING] });
        expect(deps.sharedCache.forgetWrite).toHaveBeenCalledWith({
            tags: [A],
        });
    });

    it('共有キャッシュが reject したら、CDN を捨てる', async () => {
        const deps = make();
        deps.sharedCache.invalidateAfterWrite.mockRejectedValue(new Error('x'));
        await invalidateAfterWrite({ ...deps, tags: [A] });
        expect(deps.cdnInvalidation.invalidate).toHaveBeenCalledTimes(1);
    });

    it('CDN が reject しても reject しない', async () => {
        const deps = make();
        deps.cdnInvalidation.invalidate.mockRejectedValue(new Error('x'));
        await expect(
            invalidateAfterWrite({ ...deps, tags: [A] }),
        ).resolves.toBeUndefined();
    });
});
