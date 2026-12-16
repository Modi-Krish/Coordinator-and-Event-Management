import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '../auth/auth-user';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AppThrottlerGuard } from '../common/app-throttler.guard';
import { CallsService } from './calls.service';
import { InitiateCallDto, UpdateCallStatusDto } from './dto/calls.dto';

@Controller('calls')
@UseGuards(JwtAuthGuard, AppThrottlerGuard)
export class CallsController {
  constructor(private readonly callsService: CallsService) {}

  @Post('initiate')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  initiateCall(@CurrentUser() user: AuthUser, @Body() dto: InitiateCallDto) {
    return this.callsService.initiateCall(user, dto);
  }

  @Patch(':id/status')
  updateStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCallStatusDto,
  ) {
    return this.callsService.updateCallStatus(user, id, dto.status);
  }

  @Get('contacts')
  getContacts(@CurrentUser() user: AuthUser) {
    return this.callsService.getContacts(user);
  }

  @Get()
  getCallHistory(@CurrentUser() user: AuthUser) {
    return this.callsService.getCallHistory(user.userId);
  }
}
