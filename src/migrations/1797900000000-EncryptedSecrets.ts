import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Device secret and claim code, encrypted so a super admin can read them again.
 * Existing devices have none (only hashes were kept) until the secret is rotated
 * or the claim code reset.
 */
export class EncryptedSecrets1797900000000 implements MigrationInterface {
  name = 'EncryptedSecrets1797900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "devices" ADD "claimCodeEnc" character varying`,
    );
    await queryRunner.query(
      `ALTER TABLE "mqtt_users" ADD "passwordEnc" character varying`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "mqtt_users" DROP COLUMN "passwordEnc"`,
    );
    await queryRunner.query(`ALTER TABLE "devices" DROP COLUMN "claimCodeEnc"`);
  }
}
