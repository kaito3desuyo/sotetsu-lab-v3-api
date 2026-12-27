import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SharedCache } from '../../../core/modules/shared-cache/shared-cache.js';
import { CalendarRecentWriteV3Controller } from './calendar-recent-write.v3.controller.js';

describe('CalendarRecentWriteV3Controller', () => {
    const ID_A = 'DE94E6B3-6D6C-445E-9C35-C8F39BACF3FB';
    const ID_B = '8553e26c-38c0-4895-9ff5-b4f02572df99';
    const isWrittenSince = vi.fn();
    let app: INestApplication;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            controllers: [CalendarRecentWriteV3Controller],
            providers: [{ provide: SharedCache, useValue: { isWrittenSince } }],
        }).compile();
        app = moduleRef.createNestApplication();
        app.useGlobalPipes(new ValidationPipe({ transform: true }));
        await app.init();
    });
    afterAll(async () => {
        await app.close();
    });
    beforeEach(() => {
        isWrittenSince.mockReset().mockResolvedValue(true);
    });

    it('トークン無しで聞け、1 時間前からの書き込みの有無だけを返す', async () => {
        const before = Date.now();
        const response = await request(app.getHttpServer())
            .get(`/recent-write?calendarIds=${ID_A},${ID_B}`)
            .expect(200);

        expect(response.body).toEqual({ recentlyWritten: true });
        const [{ tags, since }] = isWrittenSince.mock.calls[0];
        expect(tags).toEqual([
            `calendar:${ID_A.toLowerCase()}`,
            `calendar:${ID_B}`,
        ]);
        expect(since).toBeGreaterThanOrEqual(before - 60 * 60_000);
        expect(since).toBeLessThanOrEqual(Date.now() - 60 * 60_000);
    });

    it.each([
        ['無い', ''],
        ['空', '?calendarIds='],
        ['UUID でない', '?calendarIds=abc'],
        ['51 件', `?calendarIds=${Array(51).fill(ID_B).join(',')}`],
    ])('calendarIds が%sなら 400', async (_label, query) => {
        await request(app.getHttpServer())
            .get(`/recent-write${query}`)
            .expect(400);
        expect(isWrittenSince).not.toHaveBeenCalled();
    });
});
