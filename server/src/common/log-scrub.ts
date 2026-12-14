/**
 * Очистка адресов перед записью в журнал сервера. В адресах бывают одноразовые токены (сброс пароля,
 * подтверждение почты, ссылка на скачивание файла): кто читает журнал, не должен получить доступ по ним.
 */

// Сегмент пути сразу после «слова-токена»: /auth/password-token/<токен>, /change-email/confirm/<токен>, /files/dl/<токен>.
const TOKEN_SEGMENT_RE = /(\/(?:password-token|confirm|dl|token|student-link)\/)[^/?#\s]+/gi
// Токены в строке запроса: ?token=…&access_token=…
const TOKEN_QUERY_RE = /([?&](?:token|t|access_token|refresh_token|key|code)=)[^&#\s]*/gi

export function scrubUrl(url: string | undefined | null): string {
  if (!url) return ''
  return String(url).replace(TOKEN_SEGMENT_RE, '$1[hidden]').replace(TOKEN_QUERY_RE, '$1[hidden]')
}
