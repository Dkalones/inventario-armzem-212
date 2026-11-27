# Checklist de Buffet — sincronização em nuvem

O frontend continua hospedado no GitHub Pages. Este Worker fornece autenticação por código compartilhado, armazenamento de dados no D1 e armazenamento de fotos no R2.

## 1. Criar recursos no Cloudflare

No terminal, com Node.js instalado:

```bash
npm install -g wrangler
wrangler login
wrangler d1 create checklist-buffet
wrangler r2 bucket create checklist-buffet-photos
```

Copie o `database_id` retornado pelo D1 e substitua o valor de exemplo em `wrangler.toml`.

## 2. Criar a tabela

```bash
wrangler d1 execute checklist-buffet --remote --file=./migrations/0001_shared_data.sql
```

## 3. Definir os segredos

Escolha um código forte e compartilhe apenas com quem deve acessar o checklist. Não coloque o código no GitHub.

```bash
wrangler secret put ACCESS_CODE
wrangler secret put SESSION_SECRET
```

Use um valor aleatório longo para SESSION_SECRET (pelo menos 32 caracteres).

## 4. Publicar a API

```bash
wrangler deploy
```

O comando informará o endereço `https://checklist-buffet-cloud.<sua-conta>.workers.dev`.

## API

- `GET /api/health` — verificação pública.
- `POST /api/login` — recebe `{"code":"..." }` e retorna um token de sessão válido por 7 dias.
- `GET /api/data` — exige `Authorization: Bearer <token>`.
- `PUT /api/data` — exige token e recebe `{"data":{...},"revision":0}`. A revisão evita sobrescrever silenciosamente alterações feitas em outro dispositivo.

As fotos em formato data URL são extraídas automaticamente para o bucket R2; no D1 ficam apenas as referências. A API reidrata as imagens ao retornar os dados.

## Observações

- O Worker ainda precisa ser conectado ao frontend do GitHub Pages para habilitar a tela de acesso e a sincronização automática.
- Não publique os segredos nem os adicione ao repositório.
- Faça um backup exportado do checklist antes da primeira migração para a nuvem.
- O código compartilhado dá acesso à mesma base para todos que o conhecem; qualquer pessoa com o código poderá visualizar e alterar os dados.
