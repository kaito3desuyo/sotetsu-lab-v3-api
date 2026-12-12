import { MigrationInterface, QueryRunner } from "typeorm";

export class DropTripExtraCalendarId1797064089453 implements MigrationInterface {
    name = 'DropTripExtraCalendarId1797064089453'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "trips" DROP CONSTRAINT "FK_e883b98f2de67fdfe608541ae2a"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_e883b98f2de67fdfe608541ae2"`);
        await queryRunner.query(`ALTER TABLE "trips" DROP COLUMN "extra_calendar_id"`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "trips" ADD "extra_calendar_id" uuid`);
        await queryRunner.query(`CREATE INDEX "IDX_e883b98f2de67fdfe608541ae2" ON "trips" USING btree ("extra_calendar_id") `);
        await queryRunner.query(`ALTER TABLE "trips" ADD CONSTRAINT "FK_e883b98f2de67fdfe608541ae2a" FOREIGN KEY ("extra_calendar_id") REFERENCES "calendars"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
    }

}
