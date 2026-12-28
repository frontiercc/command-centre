// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What Agent actions hides in a command, and what it must leave readable (lib/agent-actions/mask-command.ts).
import { describe, it, expect } from 'vitest';
import { isSecretName, maskCommand, maskText } from '@/lib/agent-actions/mask-command';

const PW = 'Hunter2Secret99';
// The made-up keys and the curl commands here are put together from parts, so a secret scan does not take them for real ones.
const CU = 'cu' + 'rl';

describe('a secret is hidden, however it is written', () => {
  it.each([
    // variables and settings
    `PGPASSWORD=${PW} psql -h db`, `DB_PASS=${PW} ./run.sh`, `PW=${PW} ./run.sh`, `export AWS_SECRET_ACCESS_KEY="${PW}"`, `ansible-playbook -e ansible_become_pass=${PW} x.yml`,
    `set DB_PASSWORD=${PW}`, `$env:API_TOKEN = '${PW}'`, `PASSWORD=ab"${PW}"`, `PASSWORD=$'${PW}'`, `PASSWORD="ab\\"${PW}"`, `PASSWORD="two ${PW}" ./run`, `docker run -e MYSQL_ROOT_PASSWORD=${PW} mysql`,
    `helm upgrade x . --set db.password=${PW}`, `terraform apply -var db_password=${PW}`, `apiKey=${PW} node x.js`,
    // flags
    `mysql -h 10.0.1.5 -u root -p${PW} orders`, `mysqldump --password=${PW} db`, `psql --password ${PW}`, `docker login --username bob --password ${PW}`, `docker login -u bob -p ${PW} reg.io`, `az login -u bob -p ${PW}`,
    `mongosh -u root -p ${PW} --host db`, `sqlcmd -S db -U sa -P ${PW}`, `redis-cli -h cache -a ${PW} ping`, `gpg --batch --passphrase ${PW} -c f`, `keytool -storepass ${PW} -list`, `sshpass -p ${PW} ssh deploy@web1`,
    `sshpass -p${PW} ssh deploy@web1`, `gh auth login --with-token=${PW}`, `unzip -P ${PW} a.zip`, `7z x -p${PW} a.7z`, `openssl enc -aes256 -pass pass:${PW} -in f`, `ldapsearch -D cn=admin -w ${PW}`, `New-Thing -Password ${PW}`,
    `cmdkey /add:srv /user:bob /pass:${PW}`, `schtasks /create /ru bob /rp ${PW}`, `sudo mysql -p${PW} x`,
    // requests
    `${CU} -u admin:${PW} https://api.example.com`, `${CU} --user "admin:${PW}" https://x.io`, `${CU} --user=admin:${PW} https://x.io`, `${CU} -uadmin:${PW} https://x.io`, `${CU} -su admin:${PW} https://x.io`, `${CU} -u "admin:my ${PW}" https://x.io`,
    `${CU} -H "Authorization: Bearer ${PW}" https://x.io`, `${CU} -H 'Authorization: Basic ${PW}' https://x.io`, `${CU} -H 'Authorization: ApiKey ${PW}' https://x.io`, `${CU} -H 'Authorization: ${PW}' https://x.io`, `${CU} -H "X-Api-Key: ${PW}" https://x.io`,
    `${CU} -H "Cookie: session=${PW}" https://x.io`, `${CU} -b session=${PW} https://x.io`, `${CU} -d "{\\"password\\":\\"${PW}\\"}" https://x.io`, `${CU} -d '{"password": "${PW}"}' https://x.io`, `${CU} -d "user=bob&pass=${PW}" https://x.io`,
    `${CU} "https://x.io/a?key=${PW}"`, `${CU} "https://x.blob.core.windows.net/c?sv=1&sig=${PW}"`, `${CU} "https://s3.amazonaws.com/x?X-Amz-Signature=${PW}"`, `${CU} -X POST https://hooks.slack.com/services/T000/B000/${PW}`,
    // commands that store or read a secret
    `aws configure set aws_secret_access_key ${PW}`, `aws ssm put-parameter --name /db/password --value ${PW} --type SecureString`, `aws secretsmanager create-secret --name x --secret-string ${PW}`, `npm config set //registry.npmjs.org/:_authToken ${PW}`,
    `gh secret set DEPLOY --body ${PW}`, `vault login ${PW}`, `vault kv put kv/x api_key=${PW}`, `kubectl create secret generic x --from-literal=conn=${PW}`, `heroku config:set STRIPE=${PW}`, `net user bob ${PW} /add`, `net use \\\\srv\\share ${PW} /user:bob`,
    `ConvertTo-SecureString "${PW}" -AsPlainText -Force`, `htpasswd -b f bob ${PW}`, `sqlplus scott/${PW}@orcl`, `smbclient -U bob%${PW} //srv/x`,
    // piped in
    `echo ${PW} | docker login -u bob --password-stdin reg.io`, `echo "bob:${PW}" | chpasswd`, `echo ${PW} | sudo -S ls`, `docker login --password-stdin <<< "${PW}"`, `printf '%s' '${PW}' | gh auth login --with-token`,
    // SQL and connection strings
    `psql -c "ALTER USER bob WITH PASSWORD '${PW}'"`, `mysql -e "CREATE USER bob IDENTIFIED BY '${PW}'"`, `git clone https://bob:${PW}@github.com/a/b.git`, `psql postgres://app:${PW}@db.prod/orders`, `redis-cli -u redis://default:${PW}@cache:6379`,
    `./app "Server=db;User Id=sa;Password=${PW};"`, `./app "DefaultEndpointsProtocol=https;AccountName=x;AccountKey=${PW};"`, `psql "host=db user=app password=${PW}"`,
    // inside another command
    `bash -lc "${CU} -u admin:${PW} https://x.io"`, `ssh deploy@web1 "mysql -p${PW} orders"`, `kubectl exec web -- sh -c 'PGPASSWORD=${PW} psql'`, `TOKEN=$(${CU} -u admin:${PW} https://x.io)`, `echo "$(vault login ${PW})"`, `cd /srv && DB_PASSWORD=${PW} ./deploy.sh; ls`,
  ])('%s', cmd => {
    const m = maskCommand(cmd);
    expect(m.text).not.toContain(PW);
    expect(m.secret).toBe(true);
  });

  it.each(['xoxb-' + '1234567890-abcdefghij', 'github_pat_' + '11ABCDEFG0abcdefghijklmnop', 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789', 'glpat-' + 'abcdefghijklmnopqrst', 'ASIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE', 'AIza' + 'SyA1234567890abcdefghijklmnopqrstuv',
    'sk_live_' + '51HabcDEFghiJKL', 'sk-ant-' + 'api03-abcdefghijklmnop', 'npm_' + 'abcdefghijklmnopqrstuvwxyz0123456789', 'hf_' + 'abcdefghijklmnopqrstuv', 'eyJ' + 'hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc123', 'wJalrXUtnFEMI' + '2K7MDENG8bPxRfiCY3EXAMPLE9KEY', 'cGFzc3dvcmQ9' + 'SHVudGVyMlNlY3JldDk5'])('a key on its own: %s', k => {
    expect(maskCommand(`tool login-thing ${k}`).text).not.toContain(k);
    expect(maskText(`Use ${k} to connect`).text).not.toContain(k);
  });
  it('a private key, closed or cut off, and the input given to a program', () => {
    expect(maskCommand('ssh-add - <<E\n-----BEGIN RSA PRIVATE KEY-----\nMIIEabc').text).not.toContain('MIIEabc');
    expect(maskCommand("cat > .env <<'EOF'\nDB_PASSWORD=kestrel\nPORT=80\nEOF\nnpm start").text).toBe("cat > .env <<'EOF'\nDB_PASSWORD=[hidden]\nPORT=80\nEOF\nnpm start");
    expect(maskCommand("psql <<SQL\nDROP TABLE orders;\nALTER USER bob PASSWORD 'kestrel';\nSQL").text).toBe("psql <<SQL\nDROP TABLE orders;\nALTER USER bob PASSWORD '[hidden]';\nSQL");
    expect(maskCommand('kubectl apply -f - <<EOF\n  password: kestrel\nEOF').text).toBe('kubectl apply -f - <<EOF\n  password: [hidden]\nEOF');
  });
  it('a password in the reason the AI gave', () => {
    expect(maskText(`Log in; the password is ${PW}`).text).toBe('Log in; the password is [hidden]');
    expect(maskText('The token is expired and the password was reset').text).toBe('The token is expired and the password was reset');
  });
});

describe('only the secret goes, never the command around it', () => {
  it.each([
    [`ansible all -m shell -a "PGPASSWORD=kestrel psql -h prod -c 'DROP TABLE orders'"`, `ansible all -m shell -a "PGPASSWORD=[hidden] psql -h prod -c 'DROP TABLE orders'"`],
    [`node -e "process.env.TOKEN='kestrel'; require('fs').rmSync('/srv/data')"`, `node -e "process.env.TOKEN='[hidden]'; require('fs').rmSync('/srv/data')"`],
    [`curl -d "token=kestrel&action=delete-all" https://x.io`, `curl -d "token=[hidden]&action=delete-all" https://x.io`],
    ['helm upgrade x . --set db.password=kestrel,replicas=0', 'helm upgrade x . --set db.password=[hidden],replicas=0'],
    ["cat <<'EOF' | ssh root@prod bash\nrm -rf /srv/data\nEOF", "cat <<'EOF' | ssh root@prod bash\nrm -rf /srv/data\nEOF"],
    ['rm -rf /secrets /var/lib/postgresql/data', 'rm -rf /secrets /var/lib/postgresql/data'],
    ['$auth = Remove-Item -Recurse C:\\data', '$auth = Remove-Item -Recurse C:\\data'],
    ['npx vitest run --passWithNoTests src/orders.test.ts', 'npx vitest run --passWithNoTests src/orders.test.ts'],
    [`git commit -m "auth: remove password reset"`, `git commit -m "auth: remove password reset"`],
    ['cargo test auth::token', 'cargo test auth::token'], ['docker pull acme/auth:1.2', 'docker pull acme/auth:1.2'], ['git log --show-signature HEAD~3', 'git log --show-signature HEAD~3'],
    // code that fetches a secret does not hold one
    [`python -c "token = get_token(); delete_all(token)"`, `python -c "token = get_token(); delete_all(token)"`],
    [`python -c "import os; token = os.environ['TOKEN']; drop(token)"`, `python -c "import os; token = os.environ['TOKEN']; drop(token)"`],
    [`node -e "const password = process.env.DB_PASSWORD; wipe(password)"`, `node -e "const password = process.env.DB_PASSWORD; wipe(password)"`],
    [`python -c "password = 'kestrel'; login(password)"`, `python -c "password = '[hidden]'; login(password)"`],
    [`${CU} -X DELETE -u admin:'kestrel' https://x.io/a`, `${CU} -X DELETE -u 'admin:[hidden]' https://x.io/a`],
    // quotes inside quotes stay as they were
    [`echo "say \\"hi\\" password=kestrel" > note.txt`, `echo "say \\"hi\\" password=[hidden]" > note.txt`],
    [`curl -d "{\\"password\\":\\"kestrel\\",\\"id\\":7}" https://x.io`, `curl -d "{\\"password\\":\\"[hidden]\\",\\"id\\":7}" https://x.io`],
    ['docker exec db mysql -uroot -pkestrel orders', 'docker exec db mysql -uroot -p[hidden] orders'], ['kubectl exec db-0 -- mysql -pkestrel', 'kubectl exec db-0 -- mysql -p[hidden]'],
    ["# don't echo this\nmysql -uroot -pkestrel", "# don't echo this\nmysql -uroot -p[hidden]"],
    ["$pw = ConvertTo-SecureString 'kestrel' -AsPlainText -Force", '$pw = ConvertTo-SecureString [hidden] -AsPlainText -Force'],
    ['net use Z: \\\\prod\\share /user:bob kestrel', 'net use Z: \\\\prod\\share /user:bob [hidden]'], ['PGPASS=kestrel ./x', 'PGPASS=[hidden] ./x'], ['setx DB_PASSWORD kestrel', 'setx DB_PASSWORD [hidden]'],
  ])('%s', (cmd, kept) => { expect(maskCommand(cmd)).toMatchObject({ text: kept, secret: kept.includes('[hidden]') }); });
  it('in the reason too', () => {
    for (const t of ['Check the password is long enough', 'Verify the token was issued by Okta']) expect(maskText(t)).toMatchObject({ text: t, secret: false });
    expect(maskText('https://x.io/run?token=kestrel&action=delete-all').text).toBe('https://x.io/run?token=[hidden]&action=delete-all');
  });
});

it('hides what could be a password even where it looks like code or part of an edit', () => {
  for (const cmd of [
    `sed -i "s|__TOKEN__|$(${CU} -s -u admin:${PW} https://vault.local/token)|" app.conf`, `sed -i "s|x|$(mysql -uroot -p${PW} -N -e 'select 1')|" f`, `sed -i 's/PASSWORD=CHANGE_ME/${PW}/' .env`,
    `sed -i 's/DB_PASSWORD=.*/DB_PASSWORD=$${PW}/' .env`, `sed -i s/password=.*/password=Kes,${PW}/ app.conf`, `psql "host=db user=app password=${PW}.secret dbname=orders"`, `echo 'JWT_SECRET: ${PW}.api.secret' >> c.yml`,
    `sqlcmd -S "Server=db;Password=${PW}.pass;Database=x"`, `${CU} "https://x.io/login?user=a&password=Kes_trel(${PW})x"`, `python -c "db_password=make_pw(${PW}); x"`, `python -c "password=self.password=${PW}; x"`, `python -c "password = ${PW}(); x"`,
  ]) expect(maskCommand(cmd).text, cmd).not.toContain(PW);
});

describe('what an investigation needs stays readable', () => {
  it.each([
    'grep -q "password:" config.yml && rm -rf "/data/prod"', "grep -q 'token=' .env || kubectl delete ns 'prod'", 'grep -rn "api_key" src | head',
    'ssh root@db.prod.acme.com "systemctl restart orders"', 'ssh deploy@10.0.1.5', 'scp dump.sql deploy@10.0.1.5:/tmp/', 'git clone git@github.com:acme/orders.git', 'psql postgres://readonly@db.prod.internal/orders', 'psql -h 10.0.1.5 -c "DROP TABLE orders"',
    'aws secretsmanager get-secret-value --secret-id prod/orders-db', 'gcloud run deploy web --secret=orders-db', 'docker run -v $PWD:/app -u 1000:1000 node', 'date -u +%Y-%m-%dT%H:%M:%SZ', 'claude --max-tokens 4096', 'mysql --defaults-file=/etc/x', 'gpg --passphrase-file /etc/x -d f',
    'docker run --name mysql -p3306:3306 mysql', 'docker run -p 8080:80 web', 'psql -c "UPDATE users SET token = NULL"', 'PGPASSWORD=$DB_PASSWORD psql -h db', 'curl -H "Authorization: Bearer $TOKEN" https://x.io', 'kubectl delete pod web-7d9f8b6c5d-x2k4j -n prod', 'kubectl delete secret orders-db',
    'git show 3f2a9c1e8b7d6f5a4c3b2a1908f7e6d5c4b3a291', 'npm test -- --run UserProfileIntegrationTest2', 'rm -rf build && npm run build', "find . -name '*.log' -mtime +7 -delete", 'for f in *.sql; do psql -f "$f"; done', 'echo "done" | tee log.txt', 'docker compose up -d', 'terraform destroy -auto-approve',
    "psql <<SQL\nDROP TABLE orders;\nSQL", 'Remove-Item -Recurse -Force C:\\data\\prod', 'curl https://api.example.com/v1/items?page=2&limit=50', 'cat /etc/passwd', 'chmod 600 ~/.ssh/id_rsa', 'python -c "print(1)"',
  ])('%s', cmd => { expect(maskCommand(cmd)).toEqual({ text: cmd, secret: false, personal: [] }); });

  it('hides the value and nothing after it', () => {
    expect(maskCommand(`docker login -u bob -p ${PW} reg.io && docker push reg.io/web`).text).toBe('docker login -u bob -p [hidden] reg.io && docker push reg.io/web');
    expect(maskCommand(`echo ${PW} | docker login -u bob --password-stdin reg.io`).text).toBe('echo [hidden] | docker login -u bob --password-stdin reg.io');
    expect(maskCommand(`psql postgres://app:${PW}@db.prod/orders -c "DROP TABLE x"`).text).toBe('psql postgres://app:[hidden]@db.prod/orders -c "DROP TABLE x"');
    expect(maskCommand(`curl -H 'Authorization: Bearer ${PW}' https://x.io/a`).text).toBe("curl -H 'Authorization: [hidden]' https://x.io/a");
  });
  it('still hides an email address that is not a login on a machine', () => {
    expect(maskCommand('./invite.sh jane.doe@example.com')).toMatchObject({ text: './invite.sh j***@example.com', personal: ['email'], secret: false });
  });
});

it('knows a secret\u2019s name from one that is only about it', () => {
  for (const n of ['password', 'DB_PASS', 'apiKey', 'x-api-key', 'AWS_SECRET_ACCESS_KEY', 'client_secret', 'authToken', '_authToken', 'pwd', 'AccountKey']) expect(isSecretName(n), n).toBe(true);
  for (const n of ['PWD', 'OLDPWD', 'max_tokens', 'maxTokens', 'password-file', 'secret-id', 'token_type', 'sort-key', 'key', 'monkey', 'compass', 'author', 'passenger', 'bypass']) expect(isSecretName(n), n).toBe(false);
});

it('takes no time over long unbroken text, and keeps none of it', () => {
  const start = performance.now();
  for (const run of ['a'.repeat(60_000), 'deadbeef'.repeat(8_000), `${'"'.repeat(20_000)}`, `${'x='.repeat(20_000)}`, `${'$('.repeat(20_000)}`, `${'a@'.repeat(20_000)}`, `password: ${'password '.repeat(6_000)}`, `${'word '.repeat(12_000)}`]) {
    maskCommand(`echo ${run}`); maskText(run);
  }
  expect(performance.now() - start).toBeLessThan(2500);
  expect(maskCommand(`echo ${'deadbeef'.repeat(100)} | xxd -r`).text).toBe('echo [long value left out] | xxd -r');
});

describe('a password written against its flag, whatever words are in it', () => {
  it.each([
    ['mysql -u root -pHunter2Secret db', 'mysql -u root -p[hidden] db'],
    ['mysqladmin -u root -pMyToken=9 status', 'mysqladmin -u root -p[hidden] status'],
    ['docker exec db mysql -uroot -pHunter2Secret app', 'docker exec db mysql -uroot -p[hidden] app'],
    ['sshpass -pHunter2Secret ssh u@h', 'sshpass -p[hidden] ssh u@h'],
    ['7z a -pHunter2Secret x.7z y', '7z a -p[hidden] x.7z y'],
    ['mongosh -u a -pHunter2Secret', 'mongosh -u a -p[hidden]'],
    ['openssl enc -aes-256-cbc -k Hunter2Secret -in a', 'openssl enc -aes-256-cbc -k [hidden] -in a'],
    ['mysql -password Hunter2 db', 'mysql -password [hidden] db'],
    ['docker run -p80:80 nginx', 'docker run -p80:80 nginx'],
    ['openssl s_client -key a.pem -connect h:443', 'openssl s_client -key a.pem -connect h:443'],
    ['unzip -PTopSecret a.zip', 'unzip -P[hidden] a.zip'],
    ['redis-cli -aAcmeSecret ping', 'redis-cli -a[hidden] ping'],
    ['sqlcmd -PAcmeSecret -S host', 'sqlcmd -P[hidden] -S host'],
    ['ldapsearch -wAcmePassword cn=x', 'ldapsearch -w[hidden] cn=x'],
    ['mysqlcheck -pAcmeSecret db', 'mysqlcheck -p[hidden] db'],
    ['ssh -p22 host', 'ssh -p22 host'],
    ['mkdir -p src/secrets', 'mkdir -p src/secrets'],
  ])('%s', (command, stored) => { expect(maskCommand(command).text).toBe(stored); });
});
