import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthContext } from '../../../core/modules/auth/auth-context.js';
import { AuthGuard } from '../../../core/modules/auth/auth.guard.js';
import { CacheControlModule } from '../../../core/modules/cache-control/cache-control.module.js';
import { validationPipeOptions } from '../../../core/configs/validator-options.js';
import { FeatureFlags } from '../../../core/modules/feature-flag/feature-flags.js';
import { UserRoleService } from '../../user/usecase/user-role.service.js';
import { Role } from '../../../core/modules/rbac/role.enum.js';
import { ConflictException } from '@nestjs/common';
import { RevisionComparisonV3Service } from '../usecase/revision-comparison.v3.service.js';
import { TripBlockV3Service } from '../usecase/trip-block.v3.service.js';
import { CopyToRevisionDto } from '../usecase/dtos/copy-to-revision.dto.js';
import { CreateTripBlockDto } from '../usecase/dtos/create-trip-block.dto.js';
import { TripBlockV3Controller } from './trip-block.v3.controller.js';

vi.mock('../../../core/modules/auth/auth.guard.js', () => ({
    AuthGuard: class {},
}));

const ID = '3f0b6a5e-8a52-4c1c-9d0a-2b5d1b8e7a11';

const validTripBlock = () => ({
    trips: [
        {
            serviceId: ID,
            tripNumber: '101A',
            tripClassId: ID,
            tripName: null,
            tripDirection: 0,
            depotIn: false,
            depotOut: false,
            calendarId: null,
            times: [
                {
                    stationId: ID,
                    stopId: null,
                    stopSequence: 1,
                    pickupType: 0,
                    dropoffType: 0,
                    arrivalDays: null,
                    arrivalTime: null,
                    departureDays: null,
                    departureTime: '05:00',
                },
            ],
            tripOperationLists: [],
        },
    ],
});

describe('TripBlockV3Controller（書き込みの役割）', () => {
    let app: INestApplication;
    let auth: AuthContext;
    const featureFlags = { isEnabled: vi.fn() };
    const service = {
        findOneById: vi.fn(),
        findTripSummaries: vi.fn(),
        createManyTripBlocks: vi.fn(),
        replaceOneTripBlock: vi.fn(),
        addTripToTripBlock: vi.fn(),
        deleteTripFromTripBlock: vi.fn(),
    };

    const revisionComparison = { find: vi.fn(), copy: vi.fn() };

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            imports: [CacheControlModule],
            controllers: [TripBlockV3Controller],
            providers: [
                { provide: TripBlockV3Service, useValue: service },
                {
                    provide: RevisionComparisonV3Service,
                    useValue: revisionComparison,
                },
                { provide: FeatureFlags, useValue: featureFlags },
                // profiles に行が無い扱い（null）なら JWT の役割のまま
                {
                    provide: UserRoleService,
                    useValue: { findRole: vi.fn().mockResolvedValue(null) },
                },
            ],
        })
            .overrideGuard(AuthGuard)
            .useValue({
                canActivate: (ctx: any) => {
                    ctx.switchToHttp().getRequest().auth = auth;
                    return true;
                },
            })
            .compile();
        app = moduleRef.createNestApplication();
        app.useGlobalPipes(new ValidationPipe(validationPipeOptions));
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        service.createManyTripBlocks.mockResolvedValue([]);
    });

    it.each([
        ['POST', '/bulk'],
        ['PUT', `/${ID}`],
        ['PATCH', `/${ID}/add-trip`],
        ['PATCH', `/${ID}/delete-trip`],
        ['POST', `/${ID}/copy-to-revision`],
    ])('reporter の %s %s は 403', async (method, path) => {
        auth = { userId: 'user-1', role: Role.REPORTER, sessionId: null };
        const res = await request(app.getHttpServer())
            [method.toLowerCase() as 'post' | 'put' | 'patch'](path)
            .send({});
        expect(res.status).toBe(403);
    });

    it('匿名の POST /bulk は 403', async () => {
        auth = { userId: 'anon-1', role: null, sessionId: null };
        const res = await request(app.getHttpServer()).post('/bulk').send([]);
        expect(res.status).toBe(403);
    });

    it('GET /:id は path の id が UUID でなければ 422', async () => {
        auth = { userId: 'anon-1', role: null, sessionId: null };
        const res = await request(app.getHttpServer()).get('/not-a-uuid');
        expect(res.status).toBe(validationPipeOptions.errorHttpStatusCode);
        expect(service.findOneById).not.toHaveBeenCalled();
    });

    it('GET /:id は UUID の id を渡す', async () => {
        auth = { userId: 'anon-1', role: null, sessionId: null };
        service.findOneById.mockResolvedValue({});
        const res = await request(app.getHttpServer()).get(`/${ID}`);
        expect(res.status).toBe(200);
        expect(service.findOneById).toHaveBeenCalledWith({
            id: ID,
            include: undefined,
            fields: undefined,
        });
    });

    it('GET /trip-summaries は stationId を service に渡す', async () => {
        auth = { userId: 'editor-1', role: Role.EDITOR, sessionId: null };
        service.findTripSummaries.mockResolvedValue([]);
        const res = await request(app.getHttpServer()).get(
            `/trip-summaries?calendarId=${ID}&tripDirection=0&stationId=${ID}`,
        );
        expect(res.status).toBe(200);
        expect(service.findTripSummaries).toHaveBeenCalledWith({
            calendarId: ID,
            tripDirection: 0,
            stationId: ID,
            bypassCache: false,
        });
    });

    it('GET /trip-summaries は stationId が UUID でなければ 422', async () => {
        auth = { userId: 'editor-1', role: Role.EDITOR, sessionId: null };
        const res = await request(app.getHttpServer()).get(
            `/trip-summaries?calendarId=${ID}&tripDirection=0&stationId=x`,
        );
        expect(res.status).toBe(validationPipeOptions.errorHttpStatusCode);
    });

    describe('GET /revision-comparison', () => {
        const url = (query: string) => `/revision-comparison?${query}`;
        const UNPROCESSABLE = validationPipeOptions.errorHttpStatusCode;

        beforeEach(() => {
            revisionComparison.find.mockResolvedValue({ groups: [] });
        });

        it.each([Role.EDITOR, Role.MANAGER])(
            '%s は 200 で、no-store',
            async (role) => {
                auth = { userId: 'u', role, sessionId: null };
                const res = await request(app.getHttpServer()).get(
                    url(`calendarId=${ID}&tripDirection=1`),
                );
                expect(res.status).toBe(200);
                expect(res.headers['cache-control']).toBe('no-store');
                expect(revisionComparison.find).toHaveBeenCalledWith({
                    calendarId: ID,
                    tripDirection: 1,
                });
                expect(service.findOneById).not.toHaveBeenCalled();
            },
        );

        it('役割なしは 403', async () => {
            auth = { userId: 'u', role: null, sessionId: null };
            const res = await request(app.getHttpServer()).get(
                url(`calendarId=${ID}&tripDirection=1`),
            );
            expect(res.status).toBe(403);
            expect(revisionComparison.find).not.toHaveBeenCalled();
        });

        it.each([
            ['calendarId が uuid でない', 'calendarId=x&tripDirection=1'],
            [
                'tripDirection が 0・1 でない',
                `calendarId=${ID}&tripDirection=2`,
            ],
            ['tripDirection が無い', `calendarId=${ID}`],
            ['tripDirection が空文字', `calendarId=${ID}&tripDirection=`],
            ['tripDirection が空白', `calendarId=${ID}&tripDirection=%20`],
        ])('%s と 422', async (_name, query) => {
            auth = { userId: 'u', role: Role.EDITOR, sessionId: null };
            const res = await request(app.getHttpServer()).get(url(query));
            expect(res.status).toBe(UNPROCESSABLE);
            expect(revisionComparison.find).not.toHaveBeenCalled();
            expect(service.findOneById).not.toHaveBeenCalled();
        });
    });

    describe('POST /:id/copy-to-revision', () => {
        const UNPROCESSABLE = validationPipeOptions.errorHttpStatusCode;
        const OTHER = '6c1e2b7a-1f43-4b0a-8d57-0e9a4f3c2b10';
        const url = `/${ID}/copy-to-revision`;
        const body = (
            trips: unknown[] = [{ tripId: ID, operationId: OTHER }],
        ) => ({
            calendarId: OTHER,
            trips,
        });

        beforeEach(() => {
            auth = { userId: 'editor-1', role: Role.EDITOR, sessionId: null };
            revisionComparison.copy.mockResolvedValue({ id: 'new-block' });
        });

        it.each([Role.EDITOR, Role.MANAGER])(
            '%s は 201 で、path の id と body を service に渡す',
            async (role) => {
                auth = { userId: 'u', role, sessionId: null };
                const res = await request(app.getHttpServer())
                    .post(url)
                    .send(body());
                expect(res.status).toBe(201);
                expect(revisionComparison.copy).toHaveBeenCalledTimes(1);
                const [arg] = revisionComparison.copy.mock.calls[0];
                expect(arg.tripBlockId).toBe(ID);
                expect(arg.dto).toBeInstanceOf(CopyToRevisionDto);
                expect(arg.dto).toMatchObject({
                    calendarId: OTHER,
                    trips: [{ tripId: ID, operationId: OTHER }],
                });
            },
        );

        it('役割なしは 403', async () => {
            auth = { userId: 'anon-1', role: null, sessionId: null };
            const res = await request(app.getHttpServer())
                .post(url)
                .send(body());
            expect(res.status).toBe(403);
            expect(revisionComparison.copy).not.toHaveBeenCalled();
        });

        it('operationId: null は 201 で、null のまま渡す', async () => {
            const res = await request(app.getHttpServer())
                .post(url)
                .send(body([{ tripId: ID, operationId: null }]));
            expect(res.status).toBe(201);
            const [arg] = revisionComparison.copy.mock.calls[0];
            expect(arg.dto.trips[0].operationId).toBeNull();
        });

        it.each([
            ['trips が空', body([])],
            ['trips が無い', { calendarId: OTHER }],
            [
                'tripId が重なる',
                body([
                    { tripId: ID, operationId: null },
                    { tripId: ID, operationId: OTHER },
                ]),
            ],
            ['operationId の省略', body([{ tripId: ID }])],
            [
                'operationId が UUID でない',
                body([{ tripId: ID, operationId: 'x' }]),
            ],
            ['operationId が空文字', body([{ tripId: ID, operationId: '' }])],
            [
                'tripId が UUID でない',
                body([{ tripId: 'x', operationId: null }]),
            ],
            ['calendarId が UUID でない', { ...body(), calendarId: 'x' }],
            ['calendarId が無い', { trips: body().trips }],
        ])('%s は 422', async (_name, payload) => {
            const res = await request(app.getHttpServer())
                .post(url)
                .send(payload);
            expect(res.status).toBe(UNPROCESSABLE);
            expect(revisionComparison.copy).not.toHaveBeenCalled();
        });

        it('path の id が UUID でなければ 422', async () => {
            const res = await request(app.getHttpServer())
                .post('/not-a-uuid/copy-to-revision')
                .send(body());
            expect(res.status).toBe(UNPROCESSABLE);
            expect(revisionComparison.copy).not.toHaveBeenCalled();
        });

        it('service の ConflictException は 409', async () => {
            revisionComparison.copy.mockRejectedValue(
                new ConflictException('ほかの人が入力しました'),
            );
            const res = await request(app.getHttpServer())
                .post(url)
                .send(body());
            expect(res.status).toBe(409);
        });
    });

    it('editor の POST /bulk は役割で弾かれない', async () => {
        auth = { userId: 'editor-1', role: Role.EDITOR, sessionId: null };
        const res = await request(app.getHttpServer()).post('/bulk').send([]);
        expect(res.status).not.toBe(403);
    });

    describe('POST /bulk の配列の中身', () => {
        const UNPROCESSABLE = validationPipeOptions.errorHttpStatusCode;

        beforeEach(() => {
            auth = { userId: 'editor-1', role: Role.EDITOR, sessionId: null };
        });

        it('正しい要素は CreateTripBlockDto の配列として service に渡す', async () => {
            const res = await request(app.getHttpServer())
                .post('/bulk')
                .send([validTripBlock()]);
            expect(res.status).toBe(201);
            const [dtos] = service.createManyTripBlocks.mock.calls[0];
            expect(dtos).toHaveLength(1);
            expect(dtos[0]).toBeInstanceOf(CreateTripBlockDto);
        });

        it('trips の無い要素は 422', async () => {
            const res = await request(app.getHttpServer())
                .post('/bulk')
                .send([{}]);
            expect(res.status).toBe(UNPROCESSABLE);
            expect(service.createManyTripBlocks).not.toHaveBeenCalled();
        });

        it('trips[0].serviceId が UUID でない要素は 422', async () => {
            const block = validTripBlock();
            block.trips[0].serviceId = 'not-a-uuid';
            const res = await request(app.getHttpServer())
                .post('/bulk')
                .send([block]);
            expect(res.status).toBe(UNPROCESSABLE);
            expect(service.createManyTripBlocks).not.toHaveBeenCalled();
        });

        it('配列でない body は 422', async () => {
            const res = await request(app.getHttpServer())
                .post('/bulk')
                .send({});
            expect(res.status).toBe(UNPROCESSABLE);
            expect(service.createManyTripBlocks).not.toHaveBeenCalled();
        });

        it('要素の中の知らない項目は落とす', async () => {
            const res = await request(app.getHttpServer())
                .post('/bulk')
                .send([{ ...validTripBlock(), unknown: 1 }]);
            expect(res.status).toBe(201);
            const [dtos] = service.createManyTripBlocks.mock.calls[0];
            expect(dtos[0]).not.toHaveProperty('unknown');
        });
    });
});
