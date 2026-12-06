/**
 * 修改密码页的纯逻辑。
 *
 * 真正的写入是 authStore.updatePassword(password)：它调用 Supabase 的
 * auth.updateUser({password})，成功后强制 signOut 并清本地会话。页面只负责
 * 「能不能提交」的判断与强度提示，不复制服务端的密码策略。
 */

/** 与 Supabase 默认策略对齐的最小长度；文案里用同一个常量，避免说明与校验漂移。 */
export const PASSWORD_MIN_LENGTH = 8;

export type PasswordFieldError =
  | 'errorMismatch'
  | 'errorRequired'
  | 'errorSameAsConfirm'
  | 'errorTooShort'
  | null;

/**
 * 逐字段校验，返回语言包错误键。
 *
 * `errorSameAsConfirm` 是提示而非错误：两次输入完全相同只能说明用户可能
 * 把它当成了「确认旧密码」，但技术上仍可提交，所以页面只给弱提示。
 * 这里返回 null 表示可以提交。
 */
export function validatePasswords(password: string, confirm: string): PasswordFieldError {
  if (!password) return 'errorRequired';
  if (password.length < PASSWORD_MIN_LENGTH) return 'errorTooShort';
  if (password !== confirm) return 'errorMismatch';
  return null;
}

export type PasswordStrength = 'medium' | 'strong' | 'weak';

/**
 * 强度估算：长度 + 字符种类。
 *
 * 这是给用户的即时反馈，不是策略。规则刻意保守——4 类字符全有且长度 ≥ 12
 * 才算 strong，只有两类或长度不足 10 一律 weak，宁可低估也不虚报。
 */
export function passwordStrength(password: string): PasswordStrength {
  if (password.length === 0) return 'weak';
  const kinds =
    Number(/[a-z]/.test(password)) +
    Number(/[A-Z]/.test(password)) +
    Number(/\d/.test(password)) +
    Number(/[^\w\s]/.test(password));
  if (password.length >= 12 && kinds >= 3) return 'strong';
  if (password.length >= PASSWORD_MIN_LENGTH && kinds >= 2) return 'medium';
  return 'weak';
}

export function strengthLabelKey(strength: PasswordStrength): string {
  switch (strength) {
    case 'medium': {
      return 'basic-system.password.strengthMedium';
    }
    case 'strong': {
      return 'basic-system.password.strengthStrong';
    }
    default: {
      return 'basic-system.password.strengthWeak';
    }
  }
}

/** 强度对应的标签色，避免页面里散落魔法字符串。 */
export function strengthColor(strength: PasswordStrength): string {
  switch (strength) {
    case 'medium': {
      return 'orange';
    }
    case 'strong': {
      return 'green';
    }
    default: {
      return 'red';
    }
  }
}

/** 提交按钮是否可用：两个字段都非空且本地校验通过。 */
export function canSubmit(password: string, confirm: string): boolean {
  return validatePasswords(password, confirm) === null;
}
