import { UseCaseError } from '../../../core/classes/custom-error.js';
import {
    FormationModifications,
    type ModificationKind,
} from './formation-modifications.domain.js';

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
    it('改造の種類が一覧に無ければ UseCaseError', () => {
        expect(() =>
            FormationModifications.create({
                ...base,
                records: [
                    {
                        vehicleId: 'v-1',
                        modifiedOn: null,
                        kind: 'unknown' as unknown as ModificationKind,
                        value: null,
                        description: null,
                    },
                ],
            }),
        ).toThrow(UseCaseError);
    });
    it('getVehicleIds は渡した車両を返す', () => {
        const d = FormationModifications.create({ ...base, records: [] });
        expect(d.getVehicleIds()).toEqual(['v-1', 'v-2']);
    });
    it('livery 以外は value が null でもよい', () => {
        const d = FormationModifications.create({
            ...base,
            records: [
                {
                    vehicleId: 'v-1',
                    modifiedOn: null,
                    kind: 'equipment',
                    value: null,
                    description: null,
                },
            ],
        });
        expect(d.getRecords()).toHaveLength(1);
    });
    it('複数の記録から getRecordsOf はその車両の分だけ返す', () => {
        const mk = (vehicleId: string, kind: ModificationKind) => ({
            vehicleId,
            modifiedOn: null,
            kind,
            value: null,
            description: null,
        });
        const d = FormationModifications.create({
            ...base,
            records: [
                mk('v-1', 'renewal'),
                mk('v-2', 'exterior'),
                mk('v-1', 'equipment'),
            ],
        });
        expect(d.getRecordsOf('v-1').map((r) => r.kind)).toEqual([
            'renewal',
            'equipment',
        ]);
        expect(d.getRecordsOf('v-2')).toHaveLength(1);
    });
    it('取り出した配列を書き換えても集約は変わらない', () => {
        const d = FormationModifications.create({ ...base, records: [] });
        (d.getVehicleIds() as string[]).push('v-9');
        (d.getRecords() as unknown[]).push({});
        expect(d.getVehicleIds()).toHaveLength(2);
        expect(d.getRecords()).toHaveLength(0);
    });
    it('livery 以外の value が空文字・description が空白だけなら null で持つ', () => {
        const d = FormationModifications.create({
            ...base,
            records: [
                {
                    vehicleId: 'v-1',
                    modifiedOn: null,
                    kind: 'renewal',
                    value: '',
                    description: '  ',
                },
            ],
        });
        expect(d.getRecords()[0]).toMatchObject({
            value: null,
            description: null,
        });
    });
    it('livery の value が空文字なら UseCaseError', () => {
        expect(() =>
            FormationModifications.create({
                ...base,
                records: [
                    {
                        vehicleId: 'v-1',
                        modifiedOn: null,
                        kind: 'livery',
                        value: '',
                        description: null,
                    },
                ],
            }),
        ).toThrow(UseCaseError);
    });
    it('重なった車両の id は順を保って 1 つにまとめる', () => {
        const d = FormationModifications.create({
            formationId: 'f-1',
            vehicleIds: ['v-2', 'v-1', 'v-2'],
            records: [],
        });
        expect(d.getVehicleIds()).toEqual(['v-2', 'v-1']);
    });
});
