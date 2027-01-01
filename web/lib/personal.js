// A student's own personal details (optional). The rules the form and the server share.
export const GENDERS = ['Male', 'Female', 'Other'];
export const MIN_AGE = 15;
export const DOB_MIN = '1950-01-01';
export const dobMax = (now = new Date()) => `${now.getFullYear() - MIN_AGE}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

// null when the details are fine, else what to correct.
export function personalProblem({ gender, dob } = {}) {
  if (!GENDERS.includes(gender)) return 'Select your gender.';
  if (typeof dob !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return 'Choose your date of birth.';
  const d = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== dob || dob < DOB_MIN || dob > dobMax()) return 'Check your date of birth.';
  return null;
}
