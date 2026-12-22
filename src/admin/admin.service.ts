import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  ILike,
  IsNull,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { decryptText, encryptText } from '../common/crypto.js';
import { claimCode, hashSecret, randomToken } from '../common/secrets.js';
import { Device } from '../devices/device.entity.js';
import { MqttUser } from '../mqtt/mqtt-user.entity.js';
import { DevicesService, DeviceView } from '../devices/devices.service.js';
import {
  nextHardwareId,
  provisionDevice,
  ProvisionedDevice,
} from '../devices/provision.js';
import { Organization } from '../orgs/org.entities.js';
import { type PlatformRole, User } from '../users/user.entity.js';
import { AdminDevicesQuery } from './admin.dto.js';

export type AdminUser = Pick<
  User,
  'id' | 'name' | 'email' | 'platformRole' | 'createdAt'
> & { orgCount: number };

export type AdminDevice = DeviceView & {
  orgName: string | null;
  /** Null while the factory tool has not confirmed the flash. */
  provisionedAt: Date | null;
};

/** The next-ID pick lost a race with another operator (unique constraint). */
const isIdTaken = (error: unknown) =>
  error instanceof ConflictException ||
  (error instanceof QueryFailedError &&
    (error.driverError as { code?: string }).code === '23505');

/** Escape LIKE wildcards in user input. */
const like = (value: string) => `%${value.replace(/[\\%_]/g, '\\$&')}%`;

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Device) private readonly devices: Repository<Device>,
    @InjectRepository(Organization)
    private readonly orgs: Repository<Organization>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly devicesService: DevicesService,
  ) {}

  async stats() {
    const offlineAfter = Number(process.env.DEVICE_OFFLINE_AFTER ?? 90);
    const [row] = (await this.dataSource.query(
      `SELECT
         (SELECT count(*)::int FROM "users") AS "users",
         (SELECT count(*)::int FROM "users" WHERE "platformRole" IS NOT NULL) AS "staff",
         (SELECT count(*)::int FROM "organizations") AS "organizations",
         (SELECT count(*)::int FROM "devices") AS "devices",
         (SELECT count(*)::int FROM "devices" WHERE "orgId" IS NOT NULL) AS "claimed",
         (SELECT count(*)::int FROM "devices"
           WHERE "lastSeenAt" > now() - make_interval(secs => $1)) AS "online",
         (SELECT count(*)::int FROM "commands"
           WHERE "createdAt" > now() - interval '24 hours') AS "commands24h"`,
      [offlineAfter],
    )) as Array<Record<string, number>>;
    return row;
  }

  async listUsers(search?: string): Promise<AdminUser[]> {
    return this.dataSource.query(
      `SELECT u."id", u."name", u."email", u."platformRole", u."createdAt",
              (SELECT count(*)::int FROM "org_members" m WHERE m."userId" = u."id") AS "orgCount"
         FROM "users" u
        WHERE $1::text IS NULL OR u."name" ILIKE $1 OR u."email" ILIKE $1
        ORDER BY u."createdAt" DESC
        LIMIT 200`,
      [search ? like(search) : null],
    );
  }

  /** The last super admin can't be demoted (by anyone, including themselves). */
  async setPlatformRole(
    targetId: string,
    platformRole: PlatformRole | null,
  ): Promise<User> {
    const target = await this.users.findOneBy({ id: targetId });
    if (!target) {
      throw new NotFoundException('User not found');
    }
    if (
      target.platformRole === 'super_admin' &&
      platformRole !== 'super_admin' &&
      (await this.users.countBy({ platformRole: 'super_admin' })) <= 1
    ) {
      throw new BadRequestException('There must be at least one super admin');
    }
    await this.users.update(targetId, { platformRole });
    return { ...target, platformRole };
  }

  async listDevices(filters: AdminDevicesQuery): Promise<AdminDevice[]> {
    const devices = await this.devices.find({
      where: {
        ...(filters.status === 'claimed' && { orgId: Not(IsNull()) }),
        ...(filters.status === 'unclaimed' && { orgId: IsNull() }),
        ...(filters.type && { typeKey: filters.type }),
        ...(filters.search && { hardwareId: ILike(like(filters.search)) }),
      },
      relations: { location: true, org: true },
      order: { createdAt: 'DESC' },
      take: 500,
    });
    return devices.map((device) => ({
      ...this.devicesService.view(device),
      orgName: device.org?.name ?? null,
      provisionedAt: device.provisionedAt,
    }));
  }

  deleteDevice(id: string): Promise<void> {
    return this.devicesService.remove(id);
  }

  nextHardwareId(typeKey: string): Promise<string> {
    return nextHardwareId(this.dataSource, typeKey);
  }

  provision(typeKey: string, hardwareId: string): Promise<ProvisionedDevice> {
    return provisionDevice(this.dataSource, typeKey, hardwareId);
  }

  /**
   * Factory tool, step 1: a device that cannot be claimed until `confirmProvisioning`.
   * The hardware ID is picked here unless given.
   */
  async startProvisioning(
    typeKey: string,
    hardwareId: string | undefined,
    userId: string,
  ): Promise<ProvisionedDevice> {
    const options = { pending: true, by: userId };
    if (hardwareId) {
      return provisionDevice(this.dataSource, typeKey, hardwareId, options);
    }
    for (let attempt = 1; ; attempt++) {
      try {
        const next = await nextHardwareId(this.dataSource, typeKey);
        return await provisionDevice(this.dataSource, typeKey, next, options);
      } catch (error) {
        if (!isIdTaken(error) || attempt >= 5) throw error;
      }
    }
  }

  /** The tool read the identity back from the board: the device may now be claimed. */
  async confirmProvisioning(
    id: string,
    firmwareVersion: string,
    hotspotPassword?: string,
  ): Promise<void> {
    const device = await this.devices.findOneBy({ id });
    if (!device) {
      throw new NotFoundException('Device not found');
    }
    if (device.provisionedAt) return; // the tool may repeat the call after a lost reply
    await this.devices.update(id, {
      provisionedAt: new Date(),
      firmwareVersion,
      hotspotPasswordEnc: hotspotPassword
        ? encryptText(hotspotPassword)
        : null,
    });
  }

  /** Removes a device whose flash failed. Never a confirmed or claimed one. */
  async discardProvisioning(id: string): Promise<void> {
    const device = await this.devices.findOneBy({ id });
    if (!device) {
      throw new NotFoundException('Device not found');
    }
    if (device.provisionedAt || device.orgId) {
      throw new ConflictException(
        'Only a device that was never confirmed can be discarded',
      );
    }
    return this.devicesService.remove(id);
  }

  /**
   * What a super admin may read about a device. A value is null when it is not kept:
   * devices made before secrets were stored encrypted, or a claim code already used.
   * Every view is logged with who looked.
   */
  async deviceSecrets(
    id: string,
    actorId: string,
  ): Promise<{
    hardwareId: string;
    deviceSecret: string | null;
    claimCode: string | null;
    hotspotPassword: string | null;
  }> {
    const device = await this.devices.findOne({
      where: { id },
      select: {
        id: true,
        hardwareId: true,
        claimCodeEnc: true,
        hotspotPasswordEnc: true,
      },
    });
    if (!device) {
      throw new NotFoundException('Device not found');
    }
    const account = await this.dataSource.getRepository(MqttUser).findOne({
      where: { deviceId: id },
      select: { id: true, passwordEnc: true },
    });
    this.logger.warn(
      `AUDIT super_admin ${actorId} viewed the secrets of ${device.hardwareId}`,
    );
    return {
      hardwareId: device.hardwareId,
      deviceSecret: account?.passwordEnc
        ? decryptText(account.passwordEnc)
        : null,
      claimCode: device.claimCodeEnc ? decryptText(device.claimCodeEnc) : null,
      hotspotPassword: device.hotspotPasswordEnc
        ? decryptText(device.hotspotPasswordEnc)
        : null,
    };
  }

  /** New label code for a device nobody has claimed. A claimed one must be released first. */
  async resetClaimCode(
    id: string,
    actorId: string,
  ): Promise<{ claimCode: string }> {
    const device = await this.devices.findOneBy({ id });
    if (!device) {
      throw new NotFoundException('Device not found');
    }
    if (device.orgId) {
      throw new ConflictException(
        'This device is claimed. Remove it from its organization first.',
      );
    }
    const code = claimCode();
    await this.devices.update(id, {
      claimCodeHash: await hashSecret(code),
      claimCodeEnc: encryptText(code),
    });
    this.logger.warn(
      `AUDIT super_admin ${actorId} reset the claim code of ${device.hardwareId}`,
    );
    return { claimCode: code };
  }

  /** New device secret. The board must be flashed with it; the old one stops working. */
  async rotateDeviceSecret(
    id: string,
    actorId: string,
  ): Promise<{ hardwareId: string; deviceSecret: string }> {
    const device = await this.devices.findOneBy({ id });
    if (!device) {
      throw new NotFoundException('Device not found');
    }
    const secret = randomToken(24);
    const { affected } = await this.dataSource.getRepository(MqttUser).update(
      { deviceId: id },
      {
        passwordHash: await hashSecret(secret),
        passwordEnc: encryptText(secret),
      },
    );
    if (!affected) {
      throw new NotFoundException('Device has no MQTT account');
    }
    this.logger.warn(
      `AUDIT super_admin ${actorId} rotated the secret of ${device.hardwareId}`,
    );
    return { hardwareId: device.hardwareId, deviceSecret: secret };
  }

  listOrganizations(): Promise<
    Array<Organization & { memberCount: number; deviceCount: number }>
  > {
    return this.dataSource.query(
      `SELECT o.*,
              (SELECT count(*)::int FROM "org_members" m WHERE m."orgId" = o."id") AS "memberCount",
              (SELECT count(*)::int FROM "devices" d WHERE d."orgId" = o."id") AS "deviceCount"
         FROM "organizations" o
        ORDER BY o."name"`,
    );
  }
}
