import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { validatorOptions } from '../../../../core/configs/validator-options.js';
import { TripBlockFindManyByFilterQuery } from './trip-block-find-many-by-filter.query.js';

const CALENDAR_ID = '3f0b6a5e-8a52-4c1c-9d0a-2b5d1b8e7a11';

describe('TripBlockFindManyByFilterQuery', () => {
    it('tripDirection を number へ変換し検証を通過する', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '1',
        });

        const errors = await validate(query);

        expect(errors).toHaveLength(0);
        expect(query.tripDirection).toBe(1);
        expect(typeof query.tripDirection).toBe('number');
    });

    it('calendarId が無い場合は検証エラーになる', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            tripDirection: '1',
        });

        const errors = await validate(query);

        expect(errors.some((e) => e.property === 'calendarId')).toBe(true);
    });

    it('tripDirection が無い場合は検証エラーになる', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: CALENDAR_ID,
        });

        const errors = await validate(query);

        expect(errors.some((e) => e.property === 'tripDirection')).toBe(true);
    });

    it('fields の入れ子（fields[資源]=項目）を受け取り、アプリ全体と同じ設定（whitelist）で落とさない', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '0',
            fields: { trip: 'tripNumber', time: 'stationId,arrivalTime' },
        });

        const errors = await validate(query, validatorOptions);

        expect(errors).toHaveLength(0);
        expect(query.fields).toEqual({
            trip: 'tripNumber',
            time: 'stationId,arrivalTime',
        });
    });

    it('fields の形はここで検めない（サービスの parseSelection が 400 を返す）', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '0',
            fields: 'tripNumber',
        });

        const errors = await validate(query, validatorOptions);

        expect(errors).toHaveLength(0);
        expect(query.fields).toBe('tripNumber');
    });

    it('include をカンマ区切りの文字列で受け取り、アプリ全体と同じ設定（whitelist）で落とさない', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '0',
            include: 'trips.times,trips.tripClass',
        });

        const errors = await validate(query, validatorOptions);

        expect(errors).toHaveLength(0);
        expect(query.include).toBe('trips.times,trips.tripClass');
    });

    it('include を繰り返し指定した配列でも受け取る', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '0',
            include: ['trips.times', 'trips.tripClass'],
        });

        const errors = await validate(query, validatorOptions);

        expect(errors).toHaveLength(0);
    });

    it('include が崩れた形（オブジェクト）でも DTO では落とさない（サービスの parseSelection が 400 にする）', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: '0',
            include: { a: 'b' },
        });

        const errors = await validate(query, validatorOptions);

        expect(errors.some((e) => e.property === 'include')).toBe(false);
        expect(query.include).toEqual({ a: 'b' });
    });

    it.each(['undefined', 'not-a-uuid', '123'])(
        'calendarId が UUID でない（%s）場合は検証エラーになる（422）',
        async (value) => {
            const query = plainToInstance(TripBlockFindManyByFilterQuery, {
                calendarId: value,
                tripDirection: 0,
            });

            const errors = await validate(query);

            expect(errors.some((e) => e.property === 'calendarId')).toBe(true);
        },
    );

    it('calendarId が UUID なら検証を通過する', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: CALENDAR_ID,
            tripDirection: 0,
        });

        const errors = await validate(query);

        expect(errors).toHaveLength(0);
    });

    describe('calendarId と calendarIds（どちらか一方だけ）', () => {
        const OTHER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

        it('両方無ければ検証エラー（422）', async () => {
            const query = plainToInstance(TripBlockFindManyByFilterQuery, {
                tripDirection: '0',
            });

            const errors = await validate(query, validatorOptions);

            expect(errors.length).toBeGreaterThan(0);
        });

        it('両方あれば検証エラー（422）', async () => {
            const query = plainToInstance(TripBlockFindManyByFilterQuery, {
                calendarId: CALENDAR_ID,
                calendarIds: OTHER_ID,
                tripDirection: '0',
            });

            const errors = await validate(query, validatorOptions);

            expect(errors.length).toBeGreaterThan(0);
        });

        it('calendarIds だけなら、カンマ区切りを配列にして通す（空白と空要素は落とす）', async () => {
            const query = plainToInstance(TripBlockFindManyByFilterQuery, {
                calendarIds: ` ${CALENDAR_ID}, ${OTHER_ID},,`,
                tripDirection: '0',
            });

            const errors = await validate(query, validatorOptions);

            expect(errors).toHaveLength(0);
            expect(query.calendarIds).toEqual([CALENDAR_ID, OTHER_ID]);
        });

        it('calendarIds を繰り返し指定した配列でも受け取る', async () => {
            const query = plainToInstance(TripBlockFindManyByFilterQuery, {
                calendarIds: [CALENDAR_ID, `${OTHER_ID},${CALENDAR_ID}`],
                tripDirection: '0',
            });

            const errors = await validate(query, validatorOptions);

            expect(errors).toHaveLength(0);
            expect(query.calendarIds).toEqual([
                CALENDAR_ID,
                OTHER_ID,
                CALENDAR_ID,
            ]);
        });

        it('calendarIds に UUID でないものがあれば検証エラー', async () => {
            const query = plainToInstance(TripBlockFindManyByFilterQuery, {
                calendarIds: `${CALENDAR_ID},not-a-uuid`,
                tripDirection: '0',
            });

            const errors = await validate(query, validatorOptions);

            expect(errors.some((e) => e.property === 'calendarIds')).toBe(true);
        });

        it('calendarIds が空文字なら検証エラー', async () => {
            const query = plainToInstance(TripBlockFindManyByFilterQuery, {
                calendarIds: '',
                tripDirection: '0',
            });

            const errors = await validate(query, validatorOptions);

            expect(errors.some((e) => e.property === 'calendarIds')).toBe(true);
        });

        it('calendarIds が 20 個なら通り、21 個なら検証エラー', async () => {
            const ids = (n: number) =>
                Array.from(
                    { length: n },
                    (_, i) =>
                        `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
                ).join(',');

            const ok = plainToInstance(TripBlockFindManyByFilterQuery, {
                calendarIds: ids(20),
                tripDirection: '0',
            });
            const ng = plainToInstance(TripBlockFindManyByFilterQuery, {
                calendarIds: ids(21),
                tripDirection: '0',
            });

            expect(await validate(ok, validatorOptions)).toHaveLength(0);
            expect(
                (await validate(ng, validatorOptions)).some(
                    (e) => e.property === 'calendarIds',
                ),
            ).toBe(true);
        });

        it('includeSpecials は "true" のときだけ true', async () => {
            const make = (value?: string) =>
                plainToInstance(TripBlockFindManyByFilterQuery, {
                    calendarId: CALENDAR_ID,
                    tripDirection: '0',
                    ...(value === undefined ? {} : { includeSpecials: value }),
                });

            const on = make('true');
            const off = make('false');
            const other = make('1');
            const none = make();

            for (const q of [on, off, other, none]) {
                expect(await validate(q, validatorOptions)).toHaveLength(0);
            }
            expect(on.includeSpecials).toBe(true);
            expect(off.includeSpecials).toBe(false);
            expect(other.includeSpecials).toBe(false);
            expect(none.includeSpecials).toBeUndefined();
        });
    });

    it('calendarId と calendarIds の両方があり、calendarId が UUID でないときも calendarId の検証エラーになる', async () => {
        const query = plainToInstance(TripBlockFindManyByFilterQuery, {
            calendarId: 'not-a-uuid',
            calendarIds: CALENDAR_ID,
            tripDirection: '1',
        });

        const errors = await validate(query);

        const constraints = Object.keys(
            errors.find((e) => e.property === 'calendarId')?.constraints ?? {},
        );
        expect(constraints).toContain('notWithCalendarIds');
        expect(constraints).toContain('isUuid');
    });
});
