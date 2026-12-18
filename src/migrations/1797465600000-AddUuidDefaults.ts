import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * BackfillCoreTables creates these uuid primary keys without a default, but the
 * entities rely on the database to generate them. On a fresh database, creating
 * a template, queue item or log row fails with a not-null error.
 * Setting the default is a no-op where it already exists.
 */
export class AddUuidDefaults1797465600000 implements MigrationInterface {
  name = 'AddUuidDefaults1797465600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "NotificationActionTemplates" ALTER COLUMN "templateId" SET DEFAULT gen_random_uuid()`);
    await queryRunner.query(`ALTER TABLE "NotificationQueue" ALTER COLUMN "id" SET DEFAULT gen_random_uuid()`);
    await queryRunner.query(`ALTER TABLE "notificationLogs" ALTER COLUMN "id" SET DEFAULT gen_random_uuid()`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "notificationLogs" ALTER COLUMN "id" DROP DEFAULT`);
    await queryRunner.query(`ALTER TABLE "NotificationQueue" ALTER COLUMN "id" DROP DEFAULT`);
    await queryRunner.query(`ALTER TABLE "NotificationActionTemplates" ALTER COLUMN "templateId" DROP DEFAULT`);
  }
}
