// One password rule, same as the college ERP. Shared by the browser (hint) and the server (the check that counts).
export const PASSWORD_RULES_TEXT = 'More than 8 characters, with at least one capital letter, one number and one special character (e.g. @ # $ ! %).';

// null when the password is fine, else the first rule it breaks.
export function passwordProblem(next, current) {
  if (typeof next !== 'string' || next.length < 9) return 'Password must be more than 8 characters.';
  if (next.length > 200) return 'Password is too long.';
  if (!/[A-Z]/.test(next)) return 'Password needs at least one capital letter.';
  if (!/[0-9]/.test(next)) return 'Password needs at least one number.';
  if (!/[^A-Za-z0-9]/.test(next)) return 'Password needs at least one special character (e.g. @ # $ ! %).';
  if (next === current) return 'Choose a password different from the current one.';
  return null;
}
