import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UnsupportedMediaTypeException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { AuthUser } from '../auth/auth-user';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AppThrottlerGuard } from '../common/app-throttler.guard';
import { getUploadMaxBytes } from '../common/env';
import { ALLOWED_DECLARED_MIME, ALLOWED_UPLOAD_LABEL } from '../storage/upload-validation';
import {
  AssignIssueDto,
  ListIssuesQueryDto,
  UpdatePriorityDto,
  UpdateStatusDto,
} from './dto/issue-actions.dto';
import { CreateTaskDto, ReportIssueDto } from './dto/report-issue.dto';
import { IssuesService } from './issues.service';

@Controller('issues')
@UseGuards(JwtAuthGuard, AppThrottlerGuard, RolesGuard)
export class IssuesController {
  constructor(private readonly issuesService: IssuesService) {}

  // ── Create issue (always type=ISSUE) ─────────────────────────────────────
  @Post()
  @Roles(Role.CITIZEN, Role.STAFF, Role.SUPERVISOR, Role.ADMIN)
  reportIssue(@CurrentUser() user: AuthUser, @Body() dto: ReportIssueDto) {
    return this.issuesService.reportIssue(user, dto);
  }

  // ── Create task (type=TASK) — stricter role gate ─────────────────────────
  @Post('tasks')
  @Roles(Role.STAFF, Role.SUPERVISOR, Role.ADMIN)
  createTask(@CurrentUser() user: AuthUser, @Body() dto: CreateTaskDto) {
    return this.issuesService.createTask(user, dto);
  }

  // ── List (visibility-scoped) ─────────────────────────────────────────────
  @Get()
  getIssues(@CurrentUser() user: AuthUser, @Query() query: ListIssuesQueryDto) {
    return this.issuesService.getIssues(user, query);
  }

  // ── Dashboard stats ──────────────────────────────────────────────────────
  @Get('stats/dashboard')
  getDashboardStats(@CurrentUser() user: AuthUser) {
    return this.issuesService.getDashboardStats(user);
  }

  // ── Single issue (404 when not visible to the caller) ───────────────────
  @Get(':id')
  getIssueById(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.issuesService.getIssueById(user, id);
  }

  @Get(':id/history')
  getIssueHistory(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.issuesService.getIssueHistory(user, id);
  }

  // ── Status transition (see issues/issue-workflow.ts) ─────────────────────
  @Patch(':id/status')
  updateStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStatusDto,
  ) {
    return this.issuesService.updateIssueStatus(user, id, dto);
  }

  // ── Direct assignment ────────────────────────────────────────────────────
  @Patch(':id/assign')
  @Roles(Role.STAFF, Role.SUPERVISOR, Role.ADMIN)
  assignIssue(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignIssueDto,
  ) {
    return this.issuesService.assignIssue(user, id, dto);
  }

  // ── Priority ─────────────────────────────────────────────────────────────
  @Patch(':id/priority')
  @Roles(Role.STAFF, Role.SUPERVISOR, Role.ADMIN)
  updatePriority(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePriorityDto,
  ) {
    return this.issuesService.updateIssuePriority(user, id, dto);
  }

  // ── Attachments: size-capped, type-filtered (content re-checked in the service)
  @Post(':id/attachments')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: getUploadMaxBytes(), files: 1, fields: 5, parts: 7 },
      fileFilter: (_req, file, callback) => {
        if (ALLOWED_DECLARED_MIME.has(file.mimetype)) {
          callback(null, true);
        } else {
          callback(
            new UnsupportedMediaTypeException(`Unsupported file type. Allowed: ${ALLOWED_UPLOAD_LABEL}`),
            false,
          );
        }
      },
    }),
  )
  uploadAttachment(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.issuesService.uploadAttachment(user, id, file);
  }

  // ── Delete ───────────────────────────────────────────────────────────────
  @Delete(':id')
  deleteIssue(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.issuesService.deleteIssue(user, id);
  }
}
