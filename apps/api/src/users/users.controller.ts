import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { AuthUser } from '../auth/auth-user';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AppThrottlerGuard } from '../common/app-throttler.guard';
import { CreateUserDto, SetLocationSharingDto, UpdateRolesDto } from './dto/users.dto';
import { UsersService } from './users.service';

@Controller('users')
@UseGuards(JwtAuthGuard, AppThrottlerGuard, RolesGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  // ── Create a user: supervisors/admins only, never above their own level ──
  @Post()
  @Roles(Role.SUPERVISOR, Role.ADMIN)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createUser(@CurrentUser() user: AuthUser, @Body() dto: CreateUserDto) {
    return this.usersService.createUser(user, dto);
  }

  // ── Team members (role-scoped) ───────────────────────────────────────────
  @Get('team')
  getMyTeam(@CurrentUser() user: AuthUser) {
    return this.usersService.getMyTeam(user.userId, user.roles, user.designations);
  }

  // ── Hierarchy tree ───────────────────────────────────────────────────────
  @Get('hierarchy')
  getHierarchy(@CurrentUser() user: AuthUser) {
    return this.usersService.getHierarchy(user.userId);
  }

  // ── Team location overview ───────────────────────────────────────────────
  @Get('locations')
  getTeamLocations(@CurrentUser() user: AuthUser) {
    return this.usersService.getTeamLocations(user);
  }

  // ── Single user location ─────────────────────────────────────────────────
  @Get(':id/location')
  getUserLastLocation(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.getUserLastLocation(user, id);
  }

  // ── Location sharing toggle ──────────────────────────────────────────────
  @Patch('me/location-sharing')
  setLocationSharing(@CurrentUser() user: AuthUser, @Body() dto: SetLocationSharingDto) {
    return this.usersService.setLocationSharing(user.userId, dto.enabled);
  }

  // ── Update roles/designations (admin only) ───────────────────────────────
  @Patch(':id/roles')
  @Roles(Role.ADMIN)
  updateRolesAndDesignations(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRolesDto,
  ) {
    return this.usersService.updateRolesAndDesignations(user, id, dto);
  }
}
