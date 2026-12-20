import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The factory tool creates a device, flashes it, then confirms. `provisionedAt` stays null
 * until the confirm, and a device without it cannot be claimed. Devices that already exist
 * count as provisioned when they were created.
 */
export class Provisioning1791900000000 implements MigrationInterface {
  name = 'Provisioning1791900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "devices" ADD "provisionedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(`ALTER TABLE "devices" ADD "provisionedBy" uuid`);
    await queryRunner.query(
      `UPDATE "devices" SET "provisionedAt" = "createdAt"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "devices" DROP COLUMN "provisionedBy"`,
    );
    await queryRunner.query(
      `ALTER TABLE "devices" DROP COLUMN "provisionedAt"`,
    );
  }
}
