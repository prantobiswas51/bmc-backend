import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Every unit has its own hotspot password; the owner can read it again. */
export class HotspotPassword1798000000000 implements MigrationInterface {
  name = 'HotspotPassword1798000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "devices" ADD "hotspotPasswordEnc" character varying`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "devices" DROP COLUMN "hotspotPasswordEnc"`,
    );
  }
}
