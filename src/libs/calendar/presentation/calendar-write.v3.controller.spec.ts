import { ConflictException, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../../../core/modules/auth/auth.guard.js';
import { CacheControlModule } from '../../../core/modules/cache-control/cache-control.module.js';
import { RBAC_KEY } from '../../../core/modules/rbac/rbac.decorator.js';
import { RBACGuard } from '../../../core/modules/rbac/rbac.guard.js';
import { Role } from '../../../core/modules/rbac/role.enum.js';
import { configureExpress } from '../../../core/configs/express-settings.js';
import { validationPipeOptions } from '../../../core/configs/validator-options.js';
import { CalendarDatesV3Service } from '../usecase/calendar-dates.v3.service.js';
import { CalendarV3Service } from '../usecase/calendar.v3.service.js';
import { RegularTimetableV3Service } from '../usecase/regular-timetable.v3.service.js';
import { RevisionDismissedTripsV3Service } from '../usecase/revision-dismissed-trips.v3.service.js';
import { TimetableOperationsV3Service } from '../usecase/timetable-operations.v3.service.js';
import { SpecialTimetableV3Service } from '../usecase/special-timetable.v3.service.js';
import { CalendarV3Controller } from './calendar.v3.controller.js';

vi.mock('../../../core/modules/auth/auth.guard.js', () => ({
    AuthGuard: class {},
}));

const ID = '3f0b6a5e-8a52-4c1c-9d0a-2b5d1b8e7a11';
const PARENT = '4a1c7b6f-9b63-4d2d-8e1b-3c6e2c9f8b22';
const valid = {
    calendarName: '臨時',
    parentCalendarIds: [PARENT],
    operationMode: 'append',
    operatingDates: ['2027-03-20'],
};

describe('CalendarV3Controller（臨時ダイヤの口）', () => {
    let app: NestExpressApplication;
    const calendarService = {
        findMany: vi.fn(),
        findManyRegular: vi.fn(),
        findHolidays: vi.fn(),
        findOne: vi.fn(),
    };
    const service = {
        findMany: vi.fn(),
        findOneById: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        deleteOneById: vi.fn(),
        setReplacedTrips: vi.fn(),
        copyOperationsFromParent: vi.fn(),
    };

    const operationsService = {
        addOperations: vi.fn(),
        removeOperations: vi.fn(),
        replaceOperations: vi.fn(),
    };

    const datesService = { replaceDates: vi.fn() };

    const dismissedService = { update: vi.fn() };

    const regularService = {
        createRevision: vi.fn(),
        moveRevision: vi.fn(),
        cancelRevision: vi.fn(),
    };

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            imports: [CacheControlModule],
            controllers: [CalendarV3Controller],
            providers: [
                { provide: CalendarV3Service, useValue: calendarService },
                { provide: SpecialTimetableV3Service, useValue: service },
                {
                    provide: RegularTimetableV3Service,
                    useValue: regularService,
                },
                { provide: CalendarDatesV3Service, useValue: datesService },
                {
                    provide: RevisionDismissedTripsV3Service,
                    useValue: dismissedService,
                },
                {
                    provide: TimetableOperationsV3Service,
                    useValue: operationsService,
                },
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
        service.findMany.mockResolvedValue([]);
        calendarService.findMany.mockResolvedValue([]);
        calendarService.findOne.mockResolvedValue({ id: ID });
        service.findOneById.mockResolvedValue({ id: ID });
        service.create.mockResolvedValue({ id: ID });
        service.update.mockResolvedValue({ id: ID });
        service.setReplacedTrips.mockResolvedValue({ id: ID });
        service.deleteOneById.mockResolvedValue(undefined);
        operationsService.addOperations.mockResolvedValue([]);
        operationsService.removeOperations.mockResolvedValue(undefined);
        service.copyOperationsFromParent.mockResolvedValue([]);
        regularService.createRevision.mockResolvedValue({ created: [] });
        regularService.moveRevision.mockResolvedValue({ created: [] });
        regularService.cancelRevision.mockResolvedValue(undefined);
        operationsService.replaceOperations.mockResolvedValue(undefined);
        datesService.replaceDates.mockResolvedValue(undefined);
        dismissedService.update.mockResolvedValue(undefined);
    });

    const status = validationPipeOptions.errorHttpStatusCode;

    it('ダイヤを書く口は @RBAC(MANAGER)', () => {
        const reflector = new Reflector();
        for (const m of [
            'post',
            'patch',
            'delete',
            'postRevision',
            'patchRevision',
            'deleteRevision',
            'putDates',
        ] as const) {
            expect(
                reflector.get(RBAC_KEY, CalendarV3Controller.prototype[m]),
            ).toEqual([Role.MANAGER]);
        }
    });

    it('運用と置き換える列車を書く口は @RBAC(EDITOR, MANAGER)', () => {
        const reflector = new Reflector();
        for (const m of [
            'postOperations',
            'deleteOperation',
            'putOperations',
            'postCopyFromParent',
            'putReplacedTrips',
            'patchDismissedTrips',
        ] as const) {
            expect(
                reflector.get(RBAC_KEY, CalendarV3Controller.prototype[m]),
            ).toEqual([Role.EDITOR, Role.MANAGER]);
        }
    });

    it('読み取りの口に @RBAC は無い', () => {
        const reflector = new Reflector();
        for (const m of [
            'findMany',
            'findHolidays',
            'findOne',
            'findOneBySpecificDate',
            'findManyActiveBySpecificDate',
        ] as const) {
            expect(
                reflector.get(RBAC_KEY, CalendarV3Controller.prototype[m]),
            ).toBeUndefined();
        }
    });

    it('GET /?kind=special は臨時の一覧、kind なしは今までの一覧', async () => {
        const list = await request(app.getHttpServer()).get(
            `/?kind=special&parentCalendarId=${PARENT}`,
        );
        expect(list.status).toBe(200);
        expect(service.findMany).toHaveBeenCalledWith({
            parentCalendarId: PARENT,
        });
        expect(calendarService.findMany).not.toHaveBeenCalled();

        const plain = await request(app.getHttpServer()).get('/?serviceName=x');
        expect(plain.status).toBe(200);
        expect(service.findMany).toHaveBeenCalledTimes(1);
        expect(calendarService.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ serviceName: 'x' }),
        );
    });

    it('GET /?kind は special・regular 以外・parentCalendarId は uuid でなければ 422', async () => {
        for (const q of ['kind=foo', 'kind=special&parentCalendarId=x']) {
            expect(
                (await request(app.getHttpServer()).get(`/?${q}`)).status,
            ).toBe(status);
        }
    });

    it('GET /?kind=regular は findManyRegular を返し、Cache-Control が no-store', async () => {
        const body = [{ id: 'r1', dayPattern: 'weekday' }];
        calendarService.findManyRegular.mockResolvedValue(body);
        const res = await request(app.getHttpServer()).get(
            '/?kind=regular&serviceName=x&fields[calendar]=name',
        );
        expect(res.status).toBe(200);
        expect(res.body).toEqual(body);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(calendarService.findManyRegular).toHaveBeenCalledWith();
        expect(calendarService.findMany).not.toHaveBeenCalled();
    });

    it('GET / と ?kind=special は private, max-age=3600 のまま', async () => {
        calendarService.findMany.mockResolvedValue([]);
        service.findMany.mockResolvedValue([]);
        for (const q of ['/', `/?kind=special&parentCalendarId=${PARENT}`]) {
            const res = await request(app.getHttpServer()).get(q);
            expect(res.status).toBe(200);
            expect(res.headers['cache-control']).toBe('private, max-age=3600');
        }
    });

    it('GET /holidays は from・to が必須で、3 年を超えると 422、/:id に取られない', async () => {
        const body = [{ date: '2027-03-22', status: 'aligned' }];
        calendarService.findHolidays.mockResolvedValue(body);
        const ok = await request(app.getHttpServer()).get(
            '/holidays?from=2027-01-01&to=2027-12-31',
        );
        expect(ok.status).toBe(200);
        expect(ok.body).toEqual(body);
        expect(ok.headers['cache-control']).toBe('no-store');
        expect(calendarService.findHolidays).toHaveBeenCalledWith({
            from: '2027-01-01',
            to: '2027-12-31',
        });
        expect(calendarService.findOne).not.toHaveBeenCalled();

        calendarService.findHolidays.mockClear();
        for (const q of [
            '',
            '?from=2027-01-01',
            '?to=2027-12-31',
            '?from=2027-01-01&to=2030-01-01',
            '?from=2027-12-31&to=2027-01-01',
            '?from=2027-1-1&to=2027-12-31',
        ]) {
            const res = await request(app.getHttpServer()).get(`/holidays${q}`);
            expect(res.status).toBe(status);
        }
        expect(calendarService.findHolidays).not.toHaveBeenCalled();
    });

    it('GET /:id は calendar の 1 件（/active より後ろで取り違えない）', async () => {
        const one = await request(app.getHttpServer()).get(`/${ID}`);
        expect(one.status).toBe(200);
        expect(calendarService.findOne).toHaveBeenCalledWith(
            expect.objectContaining({ id: ID }),
        );
        expect(one.body).toEqual({ id: ID });
        expect((await request(app.getHttpServer()).get('/abc')).status).toBe(
            status,
        );
    });

    it('POST は kind=special を受ける', async () => {
        const res = await request(app.getHttpServer())
            .post('/')
            .send({ ...valid, kind: 'special' });
        expect(res.status).toBe(201);
    });

    it('POST は 201 で service.create に渡す', async () => {
        const res = await request(app.getHttpServer()).post('/').send(valid);
        expect(res.status).toBe(201);
        expect(service.create).toHaveBeenCalledWith(
            expect.objectContaining(valid),
        );
    });

    it.each([
        ['kind が special でない', { ...valid, kind: 'regular' }],
        ['parentCalendarIds が空', { ...valid, parentCalendarIds: [] }],
        [
            'parentCalendarIds が uuid でない',
            { ...valid, parentCalendarIds: ['x'] },
        ],
        ['日付の形が違う', { ...valid, operatingDates: ['2027/03/20'] }],
        ['暦にない日', { ...valid, operatingDates: ['2027-02-30'] }],
        ['operatingDates が空', { ...valid, operatingDates: [] }],
        ['operationMode が違う', { ...valid, operationMode: 'x' }],
        ['calendarName が無い', { ...valid, calendarName: undefined }],
    ])('POST は %s なら 422', async (_label, body) => {
        const res = await request(app.getHttpServer()).post('/').send(body);
        expect(res.status).toBe(status);
        expect(service.create).not.toHaveBeenCalled();
    });

    it('PATCH は省略できる。値があれば検証する', async () => {
        const ok = await request(app.getHttpServer())
            .patch(`/${ID}`)
            .send({ operationMode: 'none' });
        expect(ok.status).toBe(200);
        expect(service.update).toHaveBeenCalledWith(
            ID,
            expect.objectContaining({ operationMode: 'none' }),
        );
        const ng = await request(app.getHttpServer())
            .patch(`/${ID}`)
            .send({ operationMode: 'x' });
        expect(ng.status).toBe(status);
    });

    it('PATCH は operatingDates を受けない（古い client が送っても落とし、運転日は変えない）', async () => {
        service.update.mockClear();
        const res = await request(app.getHttpServer())
            .patch(`/${ID}`)
            .send({ calendarName: '改名', operatingDates: ['2027-03-20'] });
        expect(res.status).toBe(200);
        expect(service.update).toHaveBeenCalledTimes(1);
        const dto = service.update.mock.calls[0][1];
        expect(dto).toEqual({ calendarName: '改名' });
        expect(dto).not.toHaveProperty('operatingDates');
    });

    it('DELETE は 204', async () => {
        const res = await request(app.getHttpServer()).delete(`/${ID}`);
        expect(res.status).toBe(204);
        expect(service.deleteOneById).toHaveBeenCalledWith(ID);
    });

    it('PUT /:id/replaced-trips は空を許し 200', async () => {
        const res = await request(app.getHttpServer())
            .put(`/${ID}/replaced-trips`)
            .send({ tripIds: [] });
        expect(res.status).toBe(200);
        expect(service.setReplacedTrips).toHaveBeenCalledWith(ID, []);
        const ng = await request(app.getHttpServer())
            .put(`/${ID}/replaced-trips`)
            .send({ tripIds: ['x'] });
        expect(ng.status).toBe(status);
        const missing = await request(app.getHttpServer())
            .put(`/${ID}/replaced-trips`)
            .send({});
        expect(missing.status).toBe(status);
    });

    it('POST /:id/operations は 200 個まで通り、201 個は 422', async () => {
        const res = await request(app.getHttpServer())
            .post(`/${ID}/operations`)
            .send({ operationNumbers: ['91K'] });
        expect(res.status).toBe(201);
        expect(operationsService.addOperations).toHaveBeenCalledWith(ID, [
            '91K',
        ]);
        const numbers = (n: number) =>
            Array.from({ length: n }, (_, i) => `${i}`);
        const max = await request(app.getHttpServer())
            .post(`/${ID}/operations`)
            .send({ operationNumbers: numbers(200) });
        expect(max.status).toBe(201);
        operationsService.addOperations.mockClear();
        const over = await request(app.getHttpServer())
            .post(`/${ID}/operations`)
            .send({ operationNumbers: numbers(201) });
        expect(over.status).toBe(status);
        expect(operationsService.addOperations).not.toHaveBeenCalled();
    });

    it.each([
        ['空', { operationNumbers: [] }],
        ['無い', {}],
        ['空文字', { operationNumbers: [''] }],
        ['文字列でない', { operationNumbers: [1] }],
        ['重なっている', { operationNumbers: ['91K', '91K'] }],
    ])(
        'POST /:id/operations は operationNumbers が%sなら 422',
        async (_l, body) => {
            const res = await request(app.getHttpServer())
                .post(`/${ID}/operations`)
                .send(body);
            expect(res.status).toBe(status);
            expect(operationsService.addOperations).not.toHaveBeenCalled();
        },
    );

    it('DELETE /:id/operations/:operationId は 204、uuid でなければ 422', async () => {
        const res = await request(app.getHttpServer()).delete(
            `/${ID}/operations/${PARENT}`,
        );
        expect(res.status).toBe(204);
        expect(operationsService.removeOperations).toHaveBeenCalledWith(ID, [
            PARENT,
        ]);
        const ng = await request(app.getHttpServer()).delete(
            `/${ID}/operations/x`,
        );
        expect(ng.status).toBe(status);
    });

    it('PUT /:id/operations は一覧を渡して 204、500 個まで通り、空も通る', async () => {
        const res = await request(app.getHttpServer())
            .put(`/${ID}/operations`)
            .send({ operationNumbers: ['91K', '92K'] });
        expect(res.status).toBe(204);
        expect(operationsService.replaceOperations).toHaveBeenCalledWith(
            ID,
            ['91K', '92K'],
            undefined,
        );
        const empty = await request(app.getHttpServer())
            .put(`/${ID}/operations`)
            .send({ operationNumbers: [] });
        expect(empty.status).toBe(204);
        const numbers = (n: number) =>
            Array.from({ length: n }, (_, i) => `${i}`);
        const max = await request(app.getHttpServer())
            .put(`/${ID}/operations`)
            .send({ operationNumbers: numbers(500) });
        expect(max.status).toBe(204);
        operationsService.replaceOperations.mockClear();
        for (const body of [
            { operationNumbers: numbers(501) },
            {},
            { operationNumbers: [''] },
            { operationNumbers: [1] },
            { operationNumbers: ['91K', '91K'] },
            { operationNumbers: ['a b'] },
        ]) {
            const ng = await request(app.getHttpServer())
                .put(`/${ID}/operations`)
                .send(body);
            expect(ng.status).toBe(status);
        }
        expect(operationsService.replaceOperations).not.toHaveBeenCalled();
    });

    it('PUT /:id/operations は読んだときの番号（expectedOperationNumbers）も渡し、形が違えば断る', async () => {
        const res = await request(app.getHttpServer())
            .put(`/${ID}/operations`)
            .send({
                operationNumbers: ['91K'],
                expectedOperationNumbers: ['91K', '92K'],
            });
        expect(res.status).toBe(204);
        expect(operationsService.replaceOperations).toHaveBeenCalledWith(
            ID,
            ['91K'],
            ['91K', '92K'],
        );
        operationsService.replaceOperations.mockClear();
        for (const expectedOperationNumbers of [
            'x',
            [1],
            [''],
            ['a b'],
            Array.from({ length: 501 }, (_, i) => `${i}`),
        ]) {
            const ng = await request(app.getHttpServer())
                .put(`/${ID}/operations`)
                .send({ operationNumbers: [], expectedOperationNumbers });
            expect(ng.status).toBe(status);
        }
        expect(operationsService.replaceOperations).not.toHaveBeenCalled();
    });

    it('本文付きの DELETE /:id/operations と POST/DELETE /:id/dates の口は無い', async () => {
        for (const res of [
            await request(app.getHttpServer())
                .delete(`/${ID}/operations`)
                .send({ operationIds: [PARENT] }),
            await request(app.getHttpServer())
                .post(`/${ID}/dates`)
                .send({ dates: [{ date: '2027-11-24' }] }),
            await request(app.getHttpServer())
                .delete(`/${ID}/dates`)
                .send({ dates: ['2027-11-24'] }),
        ]) {
            expect(res.status).toBe(404);
        }
    });

    it('POST /:id/operations/copy-from-parent は 201、uuid でなければ 422', async () => {
        const res = await request(app.getHttpServer()).post(
            `/${ID}/operations/copy-from-parent`,
        );
        expect(res.status).toBe(201);
        expect(service.copyOperationsFromParent).toHaveBeenCalledWith(ID);
        const ng = await request(app.getHttpServer()).post(
            '/x/operations/copy-from-parent',
        );
        expect(ng.status).toBe(status);
    });
    it('改正の口は @RBAC(MANAGER) だけ', () => {
        const reflector = new Reflector();
        for (const m of [
            'postRevision',
            'patchRevision',
            'deleteRevision',
        ] as const) {
            expect(
                reflector.get(RBAC_KEY, CalendarV3Controller.prototype[m]),
            ).toEqual([Role.MANAGER]);
        }
    });

    describe('改正の口', () => {
        const validRevision = {
            startDate: '2027-03-13',
            copyOperations: true,
            copyHolidays: false,
        };

        it('POST /revisions は 201、startDate が日付でない・copyOperations が無いと 422', async () => {
            const ok = await request(app.getHttpServer())
                .post('/revisions')
                .send(validRevision);
            expect(ok.status).toBe(201);
            expect(regularService.createRevision).toHaveBeenCalledWith(
                expect.objectContaining(validRevision),
            );
            for (const body of [
                { ...validRevision, startDate: '2027-02-30' },
                { ...validRevision, copyOperations: undefined },
                { ...validRevision, copyHolidays: 'yes' },
            ]) {
                const ng = await request(app.getHttpServer())
                    .post('/revisions')
                    .send(body);
                expect(ng.status).toBe(status);
            }
            expect(regularService.createRevision).toHaveBeenCalledTimes(1);
        });

        it('PATCH /revisions/:startDate は 200', async () => {
            const ok = await request(app.getHttpServer())
                .patch('/revisions/2027-03-13')
                .send({ startDate: '2027-03-20' });
            expect(ok.status).toBe(200);
            expect(regularService.moveRevision).toHaveBeenCalledWith(
                '2027-03-13',
                expect.objectContaining({ startDate: '2027-03-20' }),
            );
            const ng = await request(app.getHttpServer())
                .patch('/revisions/x')
                .send({ startDate: '2027-03-20' });
            expect(ng.status).toBe(status);
            const ng2 = await request(app.getHttpServer())
                .patch('/revisions/2027-03-13')
                .send({ startDate: 'x' });
            expect(ng2.status).toBe(status);
        });

        it('DELETE /revisions/:startDate は 204、:startDate が日付でなければ 422', async () => {
            const ok = await request(app.getHttpServer()).delete(
                '/revisions/2027-03-13',
            );
            expect(ok.status).toBe(204);
            expect(regularService.cancelRevision).toHaveBeenCalledWith(
                '2027-03-13',
            );
            const ng = await request(app.getHttpServer()).delete(
                '/revisions/x',
            );
            expect(ng.status).toBe(status);
            expect(regularService.cancelRevision).toHaveBeenCalledTimes(1);
        });

        it('/revisions が /:id に取られない', async () => {
            // 取られると :id（uuid）の検証で 422 になる、または臨時の service が呼ばれる
            await request(app.getHttpServer())
                .post('/revisions')
                .send(validRevision);
            await request(app.getHttpServer())
                .patch('/revisions/2027-03-13')
                .send({ startDate: '2027-03-20' });
            await request(app.getHttpServer()).delete('/revisions/2027-03-13');
            expect(regularService.createRevision).toHaveBeenCalledTimes(1);
            expect(regularService.moveRevision).toHaveBeenCalledTimes(1);
            expect(regularService.cancelRevision).toHaveBeenCalledTimes(1);
            expect(service.update).not.toHaveBeenCalled();
            expect(service.deleteOneById).not.toHaveBeenCalled();
        });
    });

    describe('日付の口', () => {
        it('日付の口は @RBAC(MANAGER)', () => {
            const reflector = new Reflector();
            for (const m of ['putDates'] as const) {
                expect(
                    reflector.get(RBAC_KEY, CalendarV3Controller.prototype[m]),
                ).toEqual([Role.MANAGER]);
            }
        });

        it('PUT /:id/dates は一覧を渡して 204、空・null の memo も通る', async () => {
            const ok = await request(app.getHttpServer())
                .put(`/${ID}/dates`)
                .send({
                    dates: [
                        { date: '2027-11-24', memo: 'テスト' },
                        { date: '2027-11-25', memo: null },
                        { date: '2027-11-26' },
                    ],
                });
            expect(ok.status).toBe(204);
            expect(datesService.replaceDates).toHaveBeenCalledWith(
                ID,
                [
                    { date: '2027-11-24', memo: 'テスト' },
                    { date: '2027-11-25', memo: null },
                    { date: '2027-11-26' },
                ],
                undefined,
            );
            const empty = await request(app.getHttpServer())
                .put(`/${ID}/dates`)
                .send({ dates: [] });
            expect(empty.status).toBe(204);
            const max = Array.from({ length: 1000 }, (_, i) => ({
                date: `2027-01-${String((i % 28) + 1).padStart(2, '0')}`,
            }));
            const okMax = await request(app.getHttpServer())
                .put(`/${ID}/dates`)
                .send({ dates: max });
            expect(okMax.status).toBe(204);
        });

        it('PUT /:id/dates は読んだときの一覧（expectedDates）も渡し、今の一覧と違えば 409', async () => {
            const ok = await request(app.getHttpServer())
                .put(`/${ID}/dates`)
                .send({
                    dates: [{ date: '2027-11-24' }],
                    expectedDates: [
                        { date: '2027-11-23', memo: '祝' },
                        { date: '2027-11-24', memo: null },
                    ],
                });
            expect(ok.status).toBe(204);
            expect(datesService.replaceDates).toHaveBeenCalledWith(
                ID,
                [{ date: '2027-11-24' }],
                [
                    { date: '2027-11-23', memo: '祝' },
                    { date: '2027-11-24', memo: null },
                ],
            );

            datesService.replaceDates.mockRejectedValueOnce(
                new ConflictException('changed'),
            );
            const conflict = await request(app.getHttpServer())
                .put(`/${ID}/dates`)
                .send({ dates: [], expectedDates: [] });
            expect(conflict.status).toBe(409);

            datesService.replaceDates.mockClear();
            for (const expectedDates of [
                [{ date: 'x' }],
                'not-an-array',
                Array.from({ length: 1001 }, () => ({ date: '2027-01-01' })),
            ]) {
                const ng = await request(app.getHttpServer())
                    .put(`/${ID}/dates`)
                    .send({ dates: [], expectedDates });
                expect(ng.status).toBe(status);
            }
            expect(datesService.replaceDates).not.toHaveBeenCalled();
        });

        it('PUT /:id/dates は 1001 個・日付でない項目・body 無しは 422', async () => {
            datesService.replaceDates.mockClear();
            const tooMany = Array.from({ length: 1001 }, () => ({
                date: '2027-01-01',
            }));
            for (const body of [
                { dates: tooMany },
                { dates: [{ date: 'x' }] },
                { dates: [{ date: '2027-02-30' }] },
                { dates: [{ date: '2027-11-24', memo: 1 }] },
                {},
            ]) {
                const ng = await request(app.getHttpServer())
                    .put(`/${ID}/dates`)
                    .send(body);
                expect(ng.status).toBe(status);
            }
            const badId = await request(app.getHttpServer())
                .put('/not-a-uuid/dates')
                .send({ dates: [] });
            expect(badId.status).toBe(status);
            expect(datesService.replaceDates).not.toHaveBeenCalled();
        });
    });

    describe('対象外の印の口', () => {
        const T1 = '33333333-3333-4333-8333-333333333331';

        it('PATCH /:id/dismissed-trips は add・remove を渡して 204', async () => {
            const res = await request(app.getHttpServer())
                .patch(`/${ID}/dismissed-trips`)
                .send({ add: [T1], remove: [] });
            expect(res.status).toBe(204);
            expect(dismissedService.update).toHaveBeenCalledWith(ID, {
                add: [T1],
                remove: [],
            });
            expect(service.update).not.toHaveBeenCalled();
        });

        it('200 個までは通り、201 個・uuid でない id・配列でない値・片方の欠けは 422', async () => {
            const many = (n: number) =>
                Array.from(
                    { length: n },
                    (_, i) =>
                        `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`,
                );
            const send = (body: unknown) =>
                request(app.getHttpServer())
                    .patch(`/${ID}/dismissed-trips`)
                    .send(body as object);
            expect((await send({ add: many(200), remove: [] })).status).toBe(
                204,
            );
            expect((await send({ add: [], remove: many(200) })).status).toBe(
                204,
            );
            for (const body of [
                { add: many(201), remove: [] },
                { add: [], remove: many(201) },
                { add: ['x'], remove: [] },
                { add: [], remove: ['x'] },
                { add: T1, remove: [] },
                { add: [], remove: T1 },
                { add: [T1] },
                { remove: [T1] },
            ]) {
                expect((await send(body)).status).toBe(status);
            }
            expect(dismissedService.update).toHaveBeenCalledTimes(2);
        });

        it(':id が uuid でなければ 422', async () => {
            const res = await request(app.getHttpServer())
                .patch('/x/dismissed-trips')
                .send({ add: [], remove: [] });
            expect(res.status).toBe(status);
        });
    });
});
