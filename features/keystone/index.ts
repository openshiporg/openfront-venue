import { createAuth } from "@keystone-6/auth";
import { config } from "@keystone-6/core";
import "dotenv/config";
import { models } from "./models";
import { permissionNames } from './access';
import { statelessSessions } from "@keystone-6/core/session";
import { extendGraphqlSchema } from "./mutations";
import { sendPasswordResetEmail } from "./lib/mail";
import { withMcpBearerSessions } from "./mcp-oauth/session";
import { pooledDatabaseUrl } from './database-url';
import { throwKeystonePrismaErrors } from './lib/keystonePrismaErrors';

const databaseURL = process.env.DATABASE_URL || "file:./keystone.db";

// Login cookies and MCP tokens are signed with SESSION_SECRET. A public fallback would let anyone forge an admin
// cookie, so production refuses to start without a real secret.
const production = process.env.NODE_ENV === "production";
const sessionSecret = process.env.SESSION_SECRET || (production ? "" : "development-only-session-secret-change-me-now");
if (production && sessionSecret.length < 32) throw new Error("SESSION_SECRET of at least 32 characters is required in production.");

const sessionConfig = {
  maxAge: 60 * 60 * 24 * 360, // How long they stay signed in?
  secret: sessionSecret,
};

const {
  S3_BUCKET_NAME: bucketName = "keystone-test",
  S3_REGION: region = "ap-southeast-2",
  S3_ACCESS_KEY_ID: accessKeyId = "keystone",
  S3_SECRET_ACCESS_KEY: secretAccessKey = "keystone",
  S3_ENDPOINT: endpoint = "https://sfo3.digitaloceanspaces.com",
} = process.env;

const { withAuth } = createAuth({
  listKey: "User",
  identityField: "email",
  secretField: "password",
  initFirstItem: {
    fields: ["name", "email", "password"],
    itemData: {
      role: {
        create: {
          name: "Admin",
          ...Object.fromEntries(permissionNames.map(name => [name, true])),
        },
      },
    },
  },
  passwordResetLink: {
    async sendToken(args) {
      // Staff reset on the dashboard, customers on the storefront; the email carries the store's name.
      const sudo = args.context.sudo();
      const user = await sudo.prisma.user.findUnique({ where: { id: String(args.itemId) }, select: { role: { select: { canAccessDashboard: true } } } });
      const settings = await sudo.prisma.storeSettings.findFirst({ select: { name: true } });
      await sendPasswordResetEmail(args.token, args.identity, { customer: !user?.role?.canAccessDashboard, storeName: settings?.name || undefined });
    },
  },
  sessionData: `
    name
    email
    role {
      id
      name
      ${permissionNames.join('\n')}
    }
  `,
});

export default withAuth(
  config({
    db: {
      provider: "postgresql",
      url: pooledDatabaseUrl(databaseURL),
      // Keystone returns failed queries as values; this makes them throw so transactions roll back.
      extendPrismaClient: throwKeystonePrismaErrors,
    },
    lists: models,
    storage: {
      my_images: {
        kind: "s3",
        type: "image",
        bucketName,
        region,
        accessKeyId,
        secretAccessKey,
        endpoint,
        signed: { expiry: 5000 },
        forcePathStyle: true,
      },
    },
    ui: {
      isAccessAllowed: ({ session }) => session?.data.role?.canAccessDashboard ?? false,
    },
    // MCP OAuth bearer tokens resolve to the approving user; everything else is unchanged.
    session: withMcpBearerSessions(statelessSessions(sessionConfig)),
    graphql: {
      extendGraphqlSchema,
    },
  })
);