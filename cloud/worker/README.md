# Checklist de Buffet — sincronização com Cloudflare D1

O site continua hospedado no GitHub Pages. A API roda em um Cloudflare Worker e usa **apenas D1**: os dados e as fotos comprimidas (data URLs/Base64) são guardados no banco. Não é necessário criar bucket R2 nem outro serviço de armazenamento.

## 1. Criar o banco D1

```bash
npm install -g wrangler
wrangler login
wrangler d1 create checklist-buffet
```

Copie o `database_id` retornado e substitua `PREENCHER_COM_O_ID_DO_D1` em `wrangler.toml`.

## 2. Criar as tabelas

```bash
wrangler d1 execute checklist-buffet --remote --file=./migrations/0001_shared_data.sql
```

Se você já executou a versão anterior da migration, remova as tabelas antigas ou aplique a migration atualizada manualmente no banco antes de publicar.

## 3. Definir os segredos

Escolha um código forte e compartilhe apenas com quem deve acessar o checklist. Não coloque o código no GitHub.

```bash
wrangler secret put ACCESS_CODE
wrangler secret put SESSION_SECRET
```

Use um valor aleatório longo para `SESSION_SECRET` (pelo menos 32 caracteres).

## 4. Publicar a API

```bash
wrangler deploy
```

O comando informará o endereço `https://checklist-buffet-cloud.<sua-conta>.workers.dev`.

## 5. Conectar o site

No `index.html`, preencha `CLOUD_API_URL` com a URL publicada pelo Worker. O site oferecerá login pelo código compartilhado.

## API

- `GET /api/health` — verificação pública.
- `POST /api/login` — recebe `{"code":"..." }` e retorna token de sessão válido por 7 dias.
- `GET /api/data` — exige `Authorization: Bearer <token>`.
- `PUT /api/data` — exige token e recebe `{"data":{...},"revision":0}`. A revisão impede sobrescrita silenciosa de dados alterados em outro dispositivo.

## Fotos e limites

As fotos continuam armazenadas como Base64 no D1, sem R2. Para respeitar o limite de 2 MB por valor/linha do D1, a API divide o JSON completo em blocos de até 1 MB e grava os blocos em linhas separadas. O banco D1 Free tem limite de 500 MB por banco; acompanhe o uso, especialmente se houver muitas fotos e históricos. O D1 também limita o resultado de uma consulta a 50 MB.

Documentação oficial: https://developers.cloudflare.com/d1/platform/limits/

## Segurança e operação

- Não publique `ACCESS_CODE` nem `SESSION_SECRET`.
- Todos que tiverem o código compartilham acesso para ler e alterar os mesmos dados.
- Faça exportações periódicas pelo botão de backup do próprio site.
- Em caso de conflito, atualize os dados da nuvem antes de continuar editando.
