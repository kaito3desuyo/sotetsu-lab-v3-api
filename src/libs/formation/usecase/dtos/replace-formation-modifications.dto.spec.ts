import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { validatorOptions } from '../../../../core/configs/validator-options.js';
import { ReplaceFormationModificationsDto } from './replace-formation-modifications.dto.js';

const V1 = '22222222-2222-4222-8222-222222222222';

async function errorsOf(record: Record<string, unknown>) {
    const dto = plainToInstance(ReplaceFormationModificationsDto, {
        records: [{ vehicleId: V1, kind: 'renewal', ...record }],
    });
    return validate(dto, validatorOptions);
}

describe('ReplaceFormationModificationsDto', () => {
    it('正しい記録は通る', async () => {
        expect(
            await errorsOf({ modifiedOn: '2024-06-10', value: 'YNB' }),
        ).toHaveLength(0);
    });

    it('modifiedOn: null は通る', async () => {
        expect(await errorsOf({ modifiedOn: null })).toHaveLength(0);
    });

    it("kind: 'paint' は検証エラー", async () => {
        expect(await errorsOf({ kind: 'paint' })).not.toHaveLength(0);
    });

    it("modifiedOn: '2024/6/10' は検証エラー", async () => {
        expect(await errorsOf({ modifiedOn: '2024/6/10' })).not.toHaveLength(0);
    });

    it('description が 501 字なら検証エラー、500 字は通る', async () => {
        expect(
            await errorsOf({ description: 'あ'.repeat(501) }),
        ).not.toHaveLength(0);
        expect(await errorsOf({ description: 'あ'.repeat(500) })).toHaveLength(
            0,
        );
    });

    it('value が 65 字なら検証エラー', async () => {
        expect(await errorsOf({ value: 'a'.repeat(65) })).not.toHaveLength(0);
    });

    it('records が 501 件なら検証エラー', async () => {
        const dto = plainToInstance(ReplaceFormationModificationsDto, {
            records: Array.from({ length: 501 }, () => ({
                vehicleId: V1,
                kind: 'renewal',
            })),
        });
        expect(await validate(dto, validatorOptions)).not.toHaveLength(0);
    });
});
