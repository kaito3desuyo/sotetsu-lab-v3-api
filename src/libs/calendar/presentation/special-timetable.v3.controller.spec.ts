import { ValidationPipe } from '@nestjs/common';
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
import { SpecialTimetableV3Service } from '../usecase/special-timetable.v3.service.js';
import { SpecialTimetableV3Controller } from './special-timetable.v3.controller.js';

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

describe('SpecialTimetableV3Controller', () => {
    let app: NestExpressApplication;
    const service = {
        findMany: vi.fn(),
        findOneById: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        deleteOneById: vi.fn(),
        setReplacedTrips: vi.fn(),
        addOperations: vi.fn(),
        removeOperation: vi.fn(),
        copyOperationsFromParent: vi.fn(),
    };

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            imports: [CacheControlModule],
            controllers: [SpecialTimetableV3Controller],
            providers: [
                { provide: SpecialTimetableV3Service, useValue: service },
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
        service.findOneById.mockResolvedValue({ id: ID });
        service.create.mockResolvedValue({ id: ID });
        service.update.mockResolvedValue({ id: ID });
        service.setReplacedTrips.mockResolvedValue({ id: ID });
        service.deleteOneById.mockResolvedValue(undefined);
        service.addOperations.mockResolvedValue([]);
        service.removeOperation.mockResolvedValue(undefined);
        service.copyOperationsFromParent.mockResolvedValue([]);
    });

    const status = validationPipeOptions.errorHttpStatusCode;

    it('書き込みの口はどれも @RBAC(EDITOR, MANAGER)', () => {
        const reflector = new Reflector();
        for (const m of [
            'post',
            'patch',
            'delete',
            'putReplacedTrips',
            'postOperations',
            'deleteOperation',
            'postCopyFromParent',
        ] as const) {
            expect(
                reflector.get(
                    RBAC_KEY,
                    SpecialTimetableV3Controller.prototype[m],
                ),
            ).toEqual([Role.EDITOR, Role.MANAGER]);
        }
    });

    it('GET / は一覧、GET /:id は 1 件（取り違えない）', async () => {
        const list = await request(app.getHttpServer()).get(
            `/?parentCalendarId=${PARENT}`,
        );
        expect(list.status).toBe(200);
        expect(service.findMany).toHaveBeenCalledWith({
            parentCalendarId: PARENT,
        });
        expect(service.findOneById).not.toHaveBeenCalled();

        const one = await request(app.getHttpServer()).get(`/${ID}`);
        expect(one.status).toBe(200);
        expect(service.findOneById).toHaveBeenCalledWith(ID);
        expect(one.body).toEqual({ id: ID });
    });

    it('GET /:id は uuid でなければ 422、parentCalendarId も', async () => {
        expect((await request(app.getHttpServer()).get('/abc')).status).toBe(
            status,
        );
        expect(
            (await request(app.getHttpServer()).get('/?parentCalendarId=x'))
                .status,
        ).toBe(status);
    });

    it('POST は 201 で service.create に渡す', async () => {
        const res = await request(app.getHttpServer()).post('/').send(valid);
        expect(res.status).toBe(201);
        expect(service.create).toHaveBeenCalledWith(
            expect.objectContaining(valid),
        );
    });

    it.each([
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
            .send({ operatingDates: ['bad'] });
        expect(ng.status).toBe(status);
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

    it('POST /:id/operations は 201 で service.addOperations に渡す', async () => {
        const res = await request(app.getHttpServer())
            .post(`/${ID}/operations`)
            .send({ operationNumbers: ['91K'] });
        expect(res.status).toBe(201);
        expect(service.addOperations).toHaveBeenCalledWith(ID, ['91K']);
    });

    it.each([
        ['空', { operationNumbers: [] }],
        ['無い', {}],
        [
            '51 個',
            { operationNumbers: Array.from({ length: 51 }, (_, i) => `${i}`) },
        ],
        ['空文字', { operationNumbers: [''] }],
        ['文字列でない', { operationNumbers: [1] }],
    ])(
        'POST /:id/operations は operationNumbers が%sなら 422',
        async (_l, body) => {
            const res = await request(app.getHttpServer())
                .post(`/${ID}/operations`)
                .send(body);
            expect(res.status).toBe(status);
            expect(service.addOperations).not.toHaveBeenCalled();
        },
    );

    it('DELETE /:id/operations/:operationId は 204、uuid でなければ 422', async () => {
        const res = await request(app.getHttpServer()).delete(
            `/${ID}/operations/${PARENT}`,
        );
        expect(res.status).toBe(204);
        expect(service.removeOperation).toHaveBeenCalledWith(ID, PARENT);
        const ng = await request(app.getHttpServer()).delete(
            `/${ID}/operations/x`,
        );
        expect(ng.status).toBe(status);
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
});
