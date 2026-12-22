import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { UserId } from '../auth/auth.decorators.js';
import { Platform } from '../auth/platform.guard.js';
import type { ProvisionedDevice } from '../devices/provision.js';
import {
  CreateMqttUserDto,
  MqttUsersQuery,
  UpdateMqttUserDto,
} from '../mqtt/mqtt-users.dto.js';
import { MqttUsersService, MqttUserView } from '../mqtt/mqtt-users.service.js';
import type { User } from '../users/user.entity.js';
import {
  AdminDevicesQuery,
  ConfirmProvisioningDto,
  NextHardwareIdQuery,
  ProvisionDeviceDto,
  SearchQuery,
  SetPlatformRoleDto,
  StartProvisioningDto,
} from './admin.dto.js';
import { AdminDevice, AdminService, AdminUser } from './admin.service.js';

/** BongoMaker staff only. */
@ApiTags('admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly mqttUsers: MqttUsersService,
  ) {}

  @Get('stats')
  @Platform('super_admin', 'developer')
  stats() {
    return this.admin.stats();
  }

  @Get('users')
  @Platform('super_admin')
  users(@Query() query: SearchQuery): Promise<AdminUser[]> {
    return this.admin.listUsers(query.search);
  }

  @Patch('users/:id')
  @Platform('super_admin')
  setRole(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetPlatformRoleDto,
  ): Promise<User> {
    return this.admin.setPlatformRole(id, dto.platformRole);
  }

  @Get('organizations')
  @Platform('super_admin', 'developer')
  organizations() {
    return this.admin.listOrganizations();
  }

  /** Every device, claimed or not, across all organizations. */
  @Get('devices')
  @Platform('super_admin', 'developer')
  devices(@Query() query: AdminDevicesQuery): Promise<AdminDevice[]> {
    return this.admin.listDevices(query);
  }

  /** Suggested next hardware ID for a type ({prefix}_00001, …). Not reserved: provisioning checks again. */
  @Get('devices/next-id')
  @Platform('super_admin', 'developer')
  async nextHardwareId(
    @Query() query: NextHardwareIdQuery,
  ): Promise<{ hardwareId: string }> {
    return { hardwareId: await this.admin.nextHardwareId(query.typeKey) };
  }

  /** Factory provisioning. The response holds the device secret and claim code; they are not shown again. */
  @Post('devices')
  @Platform('super_admin', 'developer')
  provision(@Body() dto: ProvisionDeviceDto): Promise<ProvisionedDevice> {
    return this.admin.provision(dto.typeKey, dto.hardwareId);
  }

  // --- Factory tool: create -> flash -> confirm (or discard) -------------------

  /** Creates a device that cannot be claimed yet. The response holds the secret and claim code, once. */
  @Post('provisioning')
  @Platform('super_admin')
  startProvisioning(
    @Body() dto: StartProvisioningDto,
    @UserId() userId: string,
  ): Promise<ProvisionedDevice> {
    return this.admin.startProvisioning(dto.typeKey, dto.hardwareId, userId);
  }

  /** The flash was read back from the board: the device may now be claimed. Safe to repeat. */
  @Post('provisioning/:id/confirm')
  @HttpCode(204)
  @Platform('super_admin')
  confirmProvisioning(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmProvisioningDto,
  ): Promise<void> {
    return this.admin.confirmProvisioning(
      id,
      dto.firmwareVersion,
      dto.hotspotPassword,
    );
  }

  /** Removes a device whose flash failed. Refused once it was confirmed or claimed. */
  @Delete('provisioning/:id')
  @HttpCode(204)
  @Platform('super_admin')
  discardProvisioning(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.admin.discardProvisioning(id);
  }

  /** Super admin only: the device secret and claim code, decrypted. Each view is logged. */
  @Get('devices/:id/secrets')
  @Platform('super_admin')
  deviceSecrets(
    @Param('id', ParseUUIDPipe) id: string,
    @UserId() actorId: string,
  ) {
    return this.admin.deviceSecrets(id, actorId);
  }

  @Post('devices/:id/claim-code')
  @HttpCode(200)
  @Platform('super_admin')
  resetClaimCode(
    @Param('id', ParseUUIDPipe) id: string,
    @UserId() actorId: string,
  ) {
    return this.admin.resetClaimCode(id, actorId);
  }

  @Post('devices/:id/secret')
  @HttpCode(200)
  @Platform('super_admin')
  rotateDeviceSecret(
    @Param('id', ParseUUIDPipe) id: string,
    @UserId() actorId: string,
  ) {
    return this.admin.rotateDeviceSecret(id, actorId);
  }

  /** Deletes a device with its commands, telemetry and MQTT account. Claimed devices too. */
  @Delete('devices/:id')
  @HttpCode(204)
  @Platform('super_admin')
  deleteDevice(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.admin.deleteDevice(id);
  }

  // --- MQTT -------------------------------------------------------------------

  /** Broker, connection state and the device ACL template. */
  @Get('mqtt')
  @Platform('super_admin', 'developer')
  mqttBroker() {
    return this.mqttUsers.broker();
  }

  @Get('mqtt-users')
  @Platform('super_admin', 'developer')
  listMqttUsers(@Query() query: MqttUsersQuery): Promise<MqttUserView[]> {
    return this.mqttUsers.list(query);
  }

  /** Client account (dashboards, integrations, test tools). The password is shown once. */
  @Post('mqtt-users')
  @Platform('super_admin')
  createMqttUser(@Body() dto: CreateMqttUserDto) {
    return this.mqttUsers.create(dto);
  }

  @Patch('mqtt-users/:id')
  @Platform('super_admin')
  updateMqttUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMqttUserDto,
  ): Promise<MqttUserView> {
    return this.mqttUsers.update(id, dto);
  }

  /** New password, shown once. For a device this replaces its device secret. */
  @Post('mqtt-users/:id/password')
  @Platform('super_admin')
  resetMqttPassword(@Param('id', ParseUUIDPipe) id: string) {
    return this.mqttUsers.resetPassword(id);
  }

  @Delete('mqtt-users/:id')
  @HttpCode(204)
  @Platform('super_admin')
  deleteMqttUser(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.mqttUsers.remove(id);
  }
}
