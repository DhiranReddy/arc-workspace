// One person per test worker: the server allows five sign-ups an hour from one
// address, and every test here comes from the same one. Each test still gets
// a workspace of its own.
let signedUp = null;

/** Someone signed in through the API. */
export const person = async (request) => {
  signedUp ??= newPerson(request);
  return signedUp;
};

const newPerson = async (request, name = 'Ada Lead') => {
  const email = `${name.split(' ')[0].toLowerCase()}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  const signup = await request.post('/auth/signup', {
    data: { name, email, password: 'correct horse battery' },
  });
  return { ...(await signup.json()), email };
};

export const withDemo = async (request, who) => {
  const made = await request.post('/projects/demo', {
    headers: { Authorization: `Bearer ${who.access_token}` },
  });
  return made.json();
};

/** Open the workspace as someone, on a view, without going through the form. */
export const open = async (page, who, project, view = 'overview') => {
  await page.goto('/');
  await page.evaluate(
    ([user, token, current, where]) => {
      localStorage.setItem('aas_user', JSON.stringify(user));
      localStorage.setItem('aas_token', token);
      localStorage.setItem('aas_project', JSON.stringify(current));
      localStorage.setItem('aas_view', JSON.stringify(where));
    },
    [who.user, who.access_token, project, view],
  );
  await page.reload();
};
