import { MigrationInterface, QueryRunner } from "typeorm";

export class CalendarKindTables1797026384849 implements MigrationInterface {
    name = 'CalendarKindTables1797026384849'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "calendar_cancellation_sources" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "cancellable_calendar_id" uuid NOT NULL, "special_calendar_id" uuid NOT NULL, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_57768214d8b8737d41498f6469c" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_a95bd97172aed8336cfb14ef33" ON "calendar_cancellation_sources"  ("special_calendar_id") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_5240b295d0879a42e3eafe6e7e" ON "calendar_cancellation_sources"  ("cancellable_calendar_id", "special_calendar_id") `);
        await queryRunner.query(`CREATE TABLE "calendar_parents" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "calendar_id" uuid NOT NULL, "parent_calendar_id" uuid NOT NULL, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_01b7b792ed67d877e6ad2483941" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_3e750c5f082c881d8a5485e822" ON "calendar_parents"  ("parent_calendar_id") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_d966f2785f4cfe8c1ba1cb3475" ON "calendar_parents"  ("calendar_id", "parent_calendar_id") `);
        await queryRunner.query(`CREATE TABLE "calendar_special_settings" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "calendar_id" uuid NOT NULL, "operation_mode" character varying(16) NOT NULL, "created_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_94d7f702c0aca59bd0f39287f2c" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_dbf5c9c97b5d2190098bac55ca" ON "calendar_special_settings"  ("calendar_id") `);
        await queryRunner.query(`ALTER TABLE "calendar_cancellation_sources" ADD CONSTRAINT "FK_9a66c1ccc9d7866d3a48d4cb100" FOREIGN KEY ("cancellable_calendar_id") REFERENCES "calendars"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "calendar_cancellation_sources" ADD CONSTRAINT "FK_a95bd97172aed8336cfb14ef333" FOREIGN KEY ("special_calendar_id") REFERENCES "calendars"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "calendar_parents" ADD CONSTRAINT "FK_ed40a207e848d368b6b6c990e9a" FOREIGN KEY ("calendar_id") REFERENCES "calendars"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "calendar_parents" ADD CONSTRAINT "FK_3e750c5f082c881d8a5485e822a" FOREIGN KEY ("parent_calendar_id") REFERENCES "calendars"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "calendar_special_settings" ADD CONSTRAINT "FK_dbf5c9c97b5d2190098bac55ca1" FOREIGN KEY ("calendar_id") REFERENCES "calendars"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "calendar_special_settings" DROP CONSTRAINT "FK_dbf5c9c97b5d2190098bac55ca1"`);
        await queryRunner.query(`ALTER TABLE "calendar_parents" DROP CONSTRAINT "FK_3e750c5f082c881d8a5485e822a"`);
        await queryRunner.query(`ALTER TABLE "calendar_parents" DROP CONSTRAINT "FK_ed40a207e848d368b6b6c990e9a"`);
        await queryRunner.query(`ALTER TABLE "calendar_cancellation_sources" DROP CONSTRAINT "FK_a95bd97172aed8336cfb14ef333"`);
        await queryRunner.query(`ALTER TABLE "calendar_cancellation_sources" DROP CONSTRAINT "FK_9a66c1ccc9d7866d3a48d4cb100"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_dbf5c9c97b5d2190098bac55ca"`);
        await queryRunner.query(`DROP TABLE "calendar_special_settings"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_d966f2785f4cfe8c1ba1cb3475"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_3e750c5f082c881d8a5485e822"`);
        await queryRunner.query(`DROP TABLE "calendar_parents"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_5240b295d0879a42e3eafe6e7e"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_a95bd97172aed8336cfb14ef33"`);
        await queryRunner.query(`DROP TABLE "calendar_cancellation_sources"`);
    }

}
