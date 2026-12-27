import { MigrationInterface, QueryRunner } from "typeorm";

export class RevisionDismissedTrips1798308784605 implements MigrationInterface {
    name = 'RevisionDismissedTrips1798308784605'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "revision_dismissed_trips" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "calendar_id" uuid NOT NULL, "trip_id" uuid NOT NULL, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_664a272f8606188fe6ca9e6c519" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_e97926ef313eddf6990485cb0c" ON "revision_dismissed_trips"  ("trip_id") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_378f9210e0d1c823f1f7d0d1ff" ON "revision_dismissed_trips"  ("calendar_id", "trip_id") `);
        await queryRunner.query(`ALTER TABLE "revision_dismissed_trips" ADD CONSTRAINT "FK_a97d99a144349d2f4c49398ff3d" FOREIGN KEY ("calendar_id") REFERENCES "calendars"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "revision_dismissed_trips" ADD CONSTRAINT "FK_e97926ef313eddf6990485cb0ce" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "revision_dismissed_trips" ENABLE ROW LEVEL SECURITY`);
        await queryRunner.query(`REVOKE ALL ON TABLE "revision_dismissed_trips" FROM anon, authenticated`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "revision_dismissed_trips" DROP CONSTRAINT "FK_e97926ef313eddf6990485cb0ce"`);
        await queryRunner.query(`ALTER TABLE "revision_dismissed_trips" DROP CONSTRAINT "FK_a97d99a144349d2f4c49398ff3d"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_378f9210e0d1c823f1f7d0d1ff"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_e97926ef313eddf6990485cb0c"`);
        await queryRunner.query(`DROP TABLE "revision_dismissed_trips"`);
    }

}
