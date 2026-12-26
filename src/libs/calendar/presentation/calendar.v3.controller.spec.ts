import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../../../core/modules/auth/auth.guard.js';
import { CacheControlModule } from '../../../core/modules/cache-control/cache-control.module.js';
import { RBACGuard } from '../../../core/modules/rbac/rbac.guard.js';
import { configureExpress } from '../../../core/configs/express-settings.js';
import { validationPipeOptions } from '../../../core/configs/validator-options.js';
import { SpecialTimetableV3Service } from '../usecase/special-timetable.v3.service.js';
import { CalendarDatesV3Service } from '../usecase/calendar-dates.v3.service.js';
import { RegularTimetableV3Service } from '../usecase/regular-timetable.v3.service.js';
import { RevisionDismissedTripsV3Service } from '../usecase/revision-dismissed-trips.v3.service.js';
import { TimetableOperationsV3Service } from '../usecase/timetable-operations.v3.service.js';
import { CalendarV3Service } from '../usecase/calendar.v3.service.js';
import { CalendarV3Controller } from './calendar.v3.controller.js';

vi.mock('../../../core/modules/auth/auth.guard.js', () => ({
    AuthGuard: class {},
}));

describe('CalendarV3Controller（日付の検証）', () => {
    let app: NestExpressApplication;
    const service = {
        findOneBySpecificDate: vi.fn(),
        findManyActiveBySpecificDate: vi.fn(),
        findOne: vi.fn(),
    };

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            imports: [CacheControlModule],
            controllers: [CalendarV3Controller],
            providers: [
                { provide: CalendarV3Service, useValue: service },
                { provide: SpecialTimetableV3Service, useValue: {} },
                { provide: RegularTimetableV3Service, useValue: {} },
                { provide: CalendarDatesV3Service, useValue: {} },
                { provide: TimetableOperationsV3Service, useValue: {} },
                { provide: RevisionDismissedTripsV3Service, useValue: {} },
            ],
        })
            .overrideGuard(AuthGuard)
            .useValue({ canActivate: () => true })
            .overrideGuard(RBACGuard)
            .useValue({ canActivate: () => true })
            .compile();
        app = moduleRef.createNestApplication<NestExpressApplication>();
        configureExpress(app);
        app.useGlobalPipes(new ValidationPipe(validationPipeOptions));
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        service.findOneBySpecificDate.mockResolvedValue({});
    });

    it('/as/of/:date は日付を渡す', async () => {
        const res = await request(app.getHttpServer()).get(
            '/as/of/2026-11-14?fields[calendar]=name',
        );
        expect(res.status).toBe(200);
        expect(service.findOneBySpecificDate).toHaveBeenCalledWith({
            date: '2026-11-14',
            fields: { calendar: 'name' },
        });
    });

    it.each([['/as/of/2026-02-30'], ['/as/of/garbage']])(
        '%s は 422',
        async (path) => {
            const res = await request(app.getHttpServer()).get(path);
            expect(res.status).toBe(validationPipeOptions.errorHttpStatusCode);
            expect(service.findOneBySpecificDate).not.toHaveBeenCalled();
        },
    );

    describe('/active', () => {
        it('日付を渡し、結果をそのまま返す。/:id には取られない', async () => {
            const body = [{ id: 'c1', kind: 'regular' }];
            service.findManyActiveBySpecificDate.mockResolvedValue(body);
            const res = await request(app.getHttpServer()).get(
                '/active?date=2027-03-20',
            );
            expect(res.status).toBe(200);
            expect(res.body).toEqual(body);
            expect(res.headers['cache-control']).toBe('private, max-age=3600');
            expect(service.findManyActiveBySpecificDate).toHaveBeenCalledWith({
                date: '2027-03-20',
            });
            expect(service.findOne).not.toHaveBeenCalled();
        });

        it.each([['/active?date=2027-3-20'], ['/active']])(
            '%s は検証エラー',
            async (path) => {
                const res = await request(app.getHttpServer()).get(path);
                expect(res.status).toBe(
                    validationPipeOptions.errorHttpStatusCode,
                );
                expect(
                    service.findManyActiveBySpecificDate,
                ).not.toHaveBeenCalled();
            },
        );
    });
});
