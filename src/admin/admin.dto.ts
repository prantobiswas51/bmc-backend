import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PLATFORM_ROLES, type PlatformRole } from '../users/user.entity.js';

export class SetPlatformRoleDto {
  /** super_admin, developer, or null to make them a regular customer. */
  @ValidateIf((dto: SetPlatformRoleDto) => dto.platformRole !== null)
  @IsIn(PLATFORM_ROLES)
  platformRole: PlatformRole | null;
}

export class ProvisionDeviceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  typeKey: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  hardwareId: string;
}

export class StartProvisioningDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  typeKey: string;

  /** Optional: the server picks the next free ID when left out. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  hardwareId?: string;
}

export class ConfirmProvisioningDto {
  /** The firmware version the tool flashed and read back. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  firmwareVersion: string;

  /** The WPA2 password written to this board, when its firmware supports one of its own. */
  @IsOptional()
  @Matches(/^[\x21-\x7e]{8,63}$/)
  hotspotPassword?: string;
}

export class NextHardwareIdQuery {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  typeKey: string;
}

export class SearchQuery {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class AdminDevicesQuery extends SearchQuery {
  @IsOptional()
  @IsIn(['claimed', 'unclaimed'])
  status?: 'claimed' | 'unclaimed';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  type?: string;
}
