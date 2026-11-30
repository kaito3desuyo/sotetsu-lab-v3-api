import { UseCaseError } from '../../../core/classes/custom-error.js';
import { FormationModifications } from './formation-modifications.domain.js';

describe('FormationModifications.create', () => {
    const base = { formationId: 'f-1', vehicleIds: ['v-1', 'v-2'] };
    it('行の車両の記録を受け、車両ごとに取り出せる', () => {
        const d = FormationModifications.create({
            ...base,
            records: [
                {
                    vehicleId: 'v-1',
                    modifiedOn: null,
                    kind: 'livery',
                    value: 'sotetsu-10000-ynb',
                    description: null,
                },
                {
                    vehicleId: 'v-2',
                    modifiedOn: '2024-06-10',
                    kind: 'platform-door',
                    value: null,
                    description: null,
                },
            ],
        });
        expect(d.id.value).toBe('f-1');
        expect(d.getRecordsOf('v-1')).toHaveLength(1);
        expect(d.getRecordsOf('v-2')[0].kind).toBe('platform-door');
    });
    it('行に無い車両の記録は UseCaseError', () => {
        expect(() =>
            FormationModifications.create({
                ...base,
                records: [
                    {
                        vehicleId: 'v-9',
                        modifiedOn: null,
                        kind: 'renewal',
                        value: null,
                        description: null,
                    },
                ],
            }),
        ).toThrow(UseCaseError);
    });
    it.each([null, '', '  '])(
        'livery で value が %j は UseCaseError',
        (value) => {
            expect(() =>
                FormationModifications.create({
                    ...base,
                    records: [
                        {
                            vehicleId: 'v-1',
                            modifiedOn: null,
                            kind: 'livery',
                            value,
                            description: null,
                        },
                    ],
                }),
            ).toThrow(UseCaseError);
        },
    );
    it('records が空でもよい（全部消す）', () => {
        expect(
            FormationModifications.create({
                ...base,
                records: [],
            }).getRecords(),
        ).toEqual([]);
    });
});
