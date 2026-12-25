import { AggregatedRoot } from '../../../core/classes/aggregated-root.js';
import { UseCaseError } from '../../../core/classes/custom-error.js';
import { UniqueEntityId } from '../../../core/classes/unique-entity-id.js';

export const MODIFICATION_KINDS = [
    'livery',
    'exterior',
    'renewal',
    'equipment',
    'platform-door',
] as const;

export type ModificationKind = (typeof MODIFICATION_KINDS)[number];

export interface VehicleModificationProps {
    vehicleId: string;
    modifiedOn: string | null;
    kind: ModificationKind;
    value: string | null;
    description: string | null;
}

interface IFormationModificationsProps {
    vehicleIds: string[];
    records: VehicleModificationProps[];
}

export class FormationModifications extends AggregatedRoot<IFormationModificationsProps> {
    private constructor(
        props: IFormationModificationsProps,
        id?: UniqueEntityId,
    ) {
        super(props, id);
    }

    static create(props: {
        formationId: string;
        vehicleIds: string[];
        records: VehicleModificationProps[];
    }): FormationModifications {
        const uniqueVehicleIds = [...new Set(props.vehicleIds)];
        const vehicleIds = new Set(uniqueVehicleIds);
        const normalize = (text: string | null): string | null => {
            return text === null || text.trim() === '' ? null : text;
        };
        const records = props.records.map((record) => ({
            ...record,
            value: normalize(record.value),
            description: normalize(record.description),
        }));

        for (const record of records) {
            if (
                !(MODIFICATION_KINDS as readonly string[]).includes(record.kind)
            ) {
                throw new UseCaseError('改造の種類が正しくありません', {
                    formationId: props.formationId,
                    vehicleId: record.vehicleId,
                    kind: record.kind,
                });
            }
            if (!vehicleIds.has(record.vehicleId)) {
                throw new UseCaseError(
                    'この編成の行に含まれない車両の改造は記録できません',
                    {
                        formationId: props.formationId,
                        vehicleId: record.vehicleId,
                    },
                );
            }
            if (record.kind === 'livery' && record.value === null) {
                throw new UseCaseError('塗装の改造には塗装の値が必要です', {
                    formationId: props.formationId,
                    vehicleId: record.vehicleId,
                });
            }
        }

        return new FormationModifications(
            { vehicleIds: uniqueVehicleIds, records },
            new UniqueEntityId(props.formationId),
        );
    }

    public getVehicleIds(): readonly string[] {
        return [...this._props.vehicleIds];
    }

    public getRecords(): readonly VehicleModificationProps[] {
        return [...this._props.records];
    }

    public getRecordsOf(
        vehicleId: string,
    ): readonly VehicleModificationProps[] {
        return this._props.records.filter((r) => r.vehicleId === vehicleId);
    }
}
