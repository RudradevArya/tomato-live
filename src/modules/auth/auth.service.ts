import { eq } from "drizzle-orm";
import type { Db } from "../../shared/db/client.ts";
import { users } from "../../shared/db/schema.ts";
import { AppError } from "../../shared/errors.ts";
import type { Location } from "../../shared/location.ts";
import type { Role } from "../../shared/roles.ts";
import { hashPassword, verifyPassword } from "./password.ts";

export const DEFAULT_RIDER_CAPACITY = 2;

type Credentials = { email: string; password: string };
type NewUser = Credentials & { role: Role; location?: Location | undefined };
type Identity = { id: string; role: Role };

export async function registerUser(db: Db, input: NewUser): Promise<Identity> {
  const [user] = await db
    .insert(users)
    .values({
      role: input.role,
      email: input.email,
      passwordHash: await hashPassword(input.password),
      capacity: input.role === "rider" ? DEFAULT_RIDER_CAPACITY : null,
      ...input.location,
    })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id, role: users.role });
  if (!user) throw new AppError("EMAIL_TAKEN");
  return user;
}

export async function logIn(db: Db, { email, password }: Credentials): Promise<Identity> {
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    throw new AppError("INVALID_CREDENTIALS");
  }
  return { id: user.id, role: user.role };
}
