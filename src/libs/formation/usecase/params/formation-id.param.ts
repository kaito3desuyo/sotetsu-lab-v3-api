import { IsUUID } from 'class-validator';

/** `/:formationId/modifications` */
export class FormationIdParam {
    @IsUUID()
    formationId!: string;
}
