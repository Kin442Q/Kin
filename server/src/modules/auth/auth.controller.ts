import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { Request, Response } from 'express'
import { AuthGuard } from '@nestjs/passport'
import { Throttle } from '@nestjs/throttler'

import { AuthService } from './auth.service'
import { LoginDto } from './dto/login.dto'
import { ForgotPasswordDto } from './dto/forgot-password.dto'
import { SetPasswordDto } from './dto/set-password.dto'
import { StudentLinkDto } from './dto/student-link.dto'
import { ChangePasswordDto } from './dto/change-password.dto'
import { ChangeEmailDto } from './dto/change-email.dto'
import { ConfirmEmailChangeDto } from './dto/confirm-email-change.dto'
import { EmailChangeService } from '../email-change/email-change.service'
import { PasswordTokensService } from '../password-tokens/password-tokens.service'
import { Public } from '../../common/decorators/public.decorator'
import { isOriginAllowed, refreshCookieSameSite } from '../../common/cors-origins'
import { AllowViewer } from '../../common/decorators/allow-viewer.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { AuthUser } from '../../common/types/jwt-payload'

@ApiTags('auth')
// Наблюдатель (министерство) входит, выходит и меняет пароль тут же, как все; остальное ему закрыто.
@AllowViewer({ write: true })
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passwordTokens: PasswordTokensService,
    private readonly emailChange: EmailChangeService,
  ) {}

  // ---------------- Login --------------------------------------
  @Public()
  // Подбор пароля: с одного адреса не чаще 20 раз в минуту (школы входят с общего адреса, поэтому не жёстче); ещё есть
  // счётчики по аккаунту в AuthService.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Логин по email/password' })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(dto, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    })

    this.setRefreshCookie(req, res, result.refreshToken, result.refreshTokenExpiresAt)
    return this.tokenBody(req, result)
  }

  // ---------------- Вход ученика по личной ссылке --------------
  @Public()
  // Мягкий лимит: ученики класса входят с одного школьного адреса, поэтому он выше, чем у обычного входа.
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('student-link')
  @HttpCode(200)
  @ApiOperation({ summary: 'Вход ученика по личной ссылке от классного руководителя' })
  async studentLink(
    @Body() dto: StudentLinkDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.loginWithStudentLink(dto.token, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    })
    this.setRefreshCookie(req, res, result.refreshToken, result.refreshTokenExpiresAt)
    return this.tokenBody(req, result)
  }

  // ---------------- Demo login (живое демо) --------------------
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('demo-login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Войти в живое демо (учреждение isDemo, read-only)' })
  async demoLogin(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.demoLogin({
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    })
    this.setRefreshCookie(req, res, result.refreshToken, result.refreshTokenExpiresAt)
    return this.tokenBody(req, result)
  }

  // ---------------- Forgot password ----------------------------
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('forgot-password')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Забыли пароль: ссылка на email, а без email — запрос администратору',
  })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.auth.requestPasswordReset(dto)
  }

  // ---------------- Пароль по ссылке из письма -----------------
  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('password-token/:token')
  @ApiOperation({ summary: 'Проверить ссылку из письма (приглашение или сброс пароля)' })
  checkPasswordToken(@Param('token') token: string) {
    return this.passwordTokens.inspect(token)
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('set-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Задать пароль по одноразовой ссылке из письма' })
  setPassword(@Body() dto: SetPasswordDto) {
    return this.passwordTokens.consume(dto.token, dto.password)
  }

  // ---------------- Refresh ------------------------------------
  @Public()
  @ApiCookieAuth('refreshToken')
  @UseGuards(AuthGuard('jwt-refresh'))
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // Защита от чужих страниц: обновление входа принимаем только от нашего сайта (или от приложения без Origin).
    if (!isOriginAllowed(req.headers.origin)) {
      throw new ForbiddenException('Недопустимый источник запроса')
    }
    const payload = req.user as { sub: string; jti: string; raw: string }
    const tokens = await this.auth.refresh(payload, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    })
    this.setRefreshCookie(req, res, tokens.refreshToken, tokens.refreshTokenExpiresAt)
    return this.tokenBody(req, tokens)
  }

  // ---------------- Logout -------------------------------------
  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentUser() user: AuthUser) {
    // Если есть refresh-токен (cookie у сайта, тело запроса у мобильного приложения) — извлекаем jti (быстрая decode)
    const bodyToken = (req.body as { refreshToken?: unknown } | undefined)?.refreshToken
    const refresh = req.cookies?.refreshToken ?? (typeof bodyToken === 'string' ? bodyToken : undefined)
    let jti: string | undefined
    if (refresh) {
      try {
        const decoded = JSON.parse(Buffer.from(refresh.split('.')[1], 'base64').toString())
        jti = decoded.jti
      } catch {/* */}
    }
    const accessHeader = req.headers.authorization?.replace('Bearer ', '')
    let accessJti: string | undefined
    if (accessHeader) {
      try {
        const decoded = JSON.parse(Buffer.from(accessHeader.split('.')[1], 'base64').toString())
        accessJti = decoded.jti
      } catch {/* */}
    }

    await this.auth.logout(user.sub, jti, accessJti)
    res.clearCookie('refreshToken', { path: '/api/v1/auth' })
  }

  // ---------------- Current user -------------------------------
  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({
    summary: 'Текущий пользователь + учреждение (тип, координаты, радиус)',
  })
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.sub)
  }

  // ---------------- Смена своего пароля ------------------------
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('change-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Сменить свой пароль (нужен текущий). Остальные устройства выходят.' })
  async changePassword(
    @Body() dto: ChangePasswordDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.changePassword(user.sub, dto, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    })
    this.setRefreshCookie(req, res, result.refreshToken, result.refreshTokenExpiresAt)
    return this.tokenBody(req, result)
  }

  // ---------------- Смена своего email (логина) с подтверждением письмом ----------------
  // Свою заявку видит и повторяет только сам пользователь (id берётся из токена, не из запроса).
  @ApiBearerAuth()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('change-email')
  @ApiOperation({ summary: 'Текущий email для входа и смена почты, ожидающая подтверждения (если есть)' })
  changeEmailStatus(@CurrentUser() user: AuthUser) {
    return this.emailChange.status(user.sub)
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('change-email')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Сменить свой email (логин): нужен текущий пароль; на новый адрес уходит письмо со ссылкой подтверждения',
  })
  changeEmail(@Body() dto: ChangeEmailDto, @CurrentUser() user: AuthUser) {
    return this.emailChange.request(user.sub, dto, { isDemo: user.isDemo })
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('change-email/resend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Отправить письмо с подтверждением новой почты ещё раз (не чаще раза в минуту)' })
  resendEmailChange(@CurrentUser() user: AuthUser) {
    return this.emailChange.resend(user.sub, { isDemo: user.isDemo })
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('change-email/confirm/:token')
  @ApiOperation({ summary: 'Проверить ссылку подтверждения новой почты' })
  inspectEmailChange(@Param('token') token: string) {
    return this.emailChange.inspect(token)
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('change-email/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Подтвердить новую почту по одноразовой ссылке из письма' })
  confirmEmailChange(@Body() dto: ConfirmEmailChangeDto) {
    return this.emailChange.confirm(dto.token)
  }

  // ============================================================
  /**
   * Тело ответа с токенами. Сайт получает refresh-токен в httpOnly cookie, а мобильное приложение
   * cookie не хранит: ему (заголовок `X-Client: mobile`) refresh-токен отдаётся в теле, и оно
   * присылает его в теле запроса /auth/refresh и /auth/logout.
   */
  private tokenBody(
    req: Request,
    result: { user: unknown; accessToken: string; refreshToken: string; refreshTokenExpiresAt: Date },
  ) {
    const base = { user: result.user, accessToken: result.accessToken }
    return req.headers['x-client'] === 'mobile'
      ? { ...base, refreshToken: result.refreshToken, refreshTokenExpiresAt: result.refreshTokenExpiresAt }
      : base
  }

  private setRefreshCookie(req: Request, res: Response, token: string, expiresAt: Date) {
    const isProd = process.env.NODE_ENV === 'production'
    res.cookie('refreshToken', token, {
      httpOnly: true,
      // Сайт (tahlilgar.cyou) и API (api.tahlilgar.cyou) — один «сайт» для браузера, поэтому cookie
      // SameSite=Lax: чужие страницы не смогут отправить её вообще. None остаётся только если сайт и API
      // на разных доменах (тогда Secure обязателен). В деве — Lax без Secure (http).
      secure: isProd,
      sameSite: refreshCookieSameSite(req.headers.origin, req.hostname, isProd),
      path: '/api/v1/auth',
      expires: expiresAt,
    })
  }
}
