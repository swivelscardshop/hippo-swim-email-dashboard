# Hippo Swim Email Dashboard

A local dashboard for monitoring several Gmail accounts from one Windows computer. A Google app password connects each Gmail account without a Google Cloud project.

## Start the dashboard on Windows

1. Install [Node.js 22 LTS or newer](https://nodejs.org/en/download), then open a new terminal.
2. Right-click the dashboard ZIP, choose **Extract All**, and open the extracted **hippo-email** folder. Open Terminal in the folder containing `package.json`.
3. In PowerShell, run:

   ```powershell
   npm.cmd ci
   npm.cmd start
   ```

4. Leave PowerShell running. Open [http://localhost:3000](http://localhost:3000). **Try Sample Inbox** lets you try the interface with fictional mail.

On later runs, open that same folder and run `npm.cmd start`. Press **Ctrl+C** to stop the app.

## Connect directly to Gmail without Google Cloud

1. Sign in to the Gmail account you want to connect. In [Google Account Security](https://myaccount.google.com/security), enable **2-Step Verification**.
2. Open [Google App Passwords](https://myaccount.google.com/apppasswords). Create an app password named **Hippo Swim Dashboard** and copy the 16-character password that Google generates.
3. In the dashboard, click **Connect Gmail**. Enter the Gmail address and that app password. Use the generated app password for this step and keep your regular Google password for Google sign-in.
4. Repeat the steps for each mailbox. Each address needs its own app password. Start with your personal Gmail. Google can hide app passwords for some work or school accounts, Advanced Protection accounts, or accounts configured with security keys only.

Use **All accounts** for the latest 15 matching emails per mailbox, or select one mailbox for more pages. The number beside a mailbox is its unread inbox count. The first page updates about once a minute while the dashboard is visible. Use **Refresh** to check immediately.

The Read column reflects Gmail’s current read flag. It cannot say who opened a message or when. Viewing a message in this dashboard leaves that flag alone. **Linked reply** means a later sent message references the original. **Later sent in thread** is an estimate. **Marked answered** comes from the mailbox’s answered flag. If the Sent folder is unavailable in IMAP, we show **Reply status unavailable** unless Gmail supplied an answered flag.

Direct connections monitor Gmail in read-only mode. Locally, **Connect Gmail** offers the app-password form when Google OAuth credentials are absent. With OAuth configured, it offers **Connect with Google**. OAuth-connected accounts can also send, reply, change read status, and archive from the dashboard.

## Host on Render

Sign in to the hosted dashboard with the same admin password you set in Render as `DASHBOARD_PASSWORD`. After signing in, use **Connect Gmail → Connect with Google** to authorize each mailbox. If Google asks for a password, enter your regular Gmail password on Google's own page. The dashboard receives an authorization token.

### Update an existing deployment

1. In the Render service's **Environment** tab, check `DASHBOARD_PASSWORD`. If the variable is still there, enter the same password when signing in. If you removed it, add it back with a strong password of at least 20 characters. Keep the existing `APP_STORAGE_SECRET` and disk so existing mailbox connections remain accessible.
2. In Google Cloud, enable the **Gmail API**. Under **Google Auth Platform → Clients**, create or reuse the **Web application** OAuth client. Register this exact authorized redirect URL, replacing the domain with your deployed URL:

   ```text
   https://YOUR-SERVICE.onrender.com/oauth/callback
   ```

   In **Data Access**, add the `https://www.googleapis.com/auth/gmail.modify` scope. If the Google app is in Testing, add every Gmail account you want to connect under **Audience → Test users**.
3. In Render **Environment**, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from that OAuth client. The dashboard admin login can start before these are set. You need both values to connect or reconnect Gmail using Google.
4. Commit and push the updated app files to the branch connected to Render. Wait for the redeploy, sign in with the admin password, then click **Connect Gmail → Connect with Google**. Choose the mailbox you want to connect and approve Gmail access. Repeat for additional mailboxes.

### New Render deployment

1. Push the contents of `hippo-email` to the root of a private GitHub repository. In [Render](https://dashboard.render.com/), choose **New → Blueprint** and select that repository.
2. Enter the admin password and Google OAuth values when prompted. The Blueprint creates the web service and a 1 GB disk mounted at `/var/data` and generates `APP_STORAGE_SECRET`.
3. Once Render assigns your URL, finish registering the exact `/oauth/callback` URL before connecting Gmail. If you later switch to a custom domain, set `APP_ORIGIN` to the exact HTTPS origin and register the corresponding callback in Google.

The hosted dashboard uses a single admin login. The browser session lasts up to eight hours or until the service restarts. Keep your admin password, Google client secret, and account-storage files outside the repository.

Render documentation [Deploy a Blueprint](https://render.com/docs/infrastructure-as-code) · [Persistent disks](https://render.com/docs/disks).

## Troubleshooting

| What you see | What to check |
| --- | --- |
| App Passwords is missing | Check that 2-Step Verification is on. If this is a work or school account, ask the administrator whether app passwords and IMAP access are available. |
| Google rejected the direct connection | Copy the app password Google generated for that exact account. Changing your Google account password revokes app passwords. |
| Google reports `redirect_uri_mismatch` | The OAuth client must be a **Web application** and include your exact HTTPS domain plus `/oauth/callback`. |
| Google blocks access or returns `access_denied` | Check **Audience → Test users** and use the Google account listed there. A Workspace administrator may restrict third-party OAuth. |
| Gmail requests a reconnect after several days | External apps in Google's Testing status typically get refresh tokens that expire after seven days with Gmail permissions. Reconnect the account to resume testing. |
| An account from the old read-only version opens email but can't change it | If you copied its `accounts.json` into the new folder, it is migrated to encrypted storage. Reconnect the account using the same OAuth client and grant the new permission. |
| Port 3000 is already in use | Stop the other local dashboard or process using that port before starting this copy. |

For local use, app passwords and OAuth tokens are stored in encrypted `accounts.enc`, with their key in `accounts.key`. Render stores the encrypted accounts file on its persistent disk and uses the storage secret from its environment. Keep both kinds of keys and `.env` private. **Manage accounts → Disconnect** removes that dashboard's saved access. To revoke a direct connection at Google, remove the password under [App Passwords](https://myaccount.google.com/apppasswords). For OAuth, remove the app under [Google Account connections](https://myaccount.google.com/connections). Local and hosted deployments use a single-operator dashboard. Its optional OAuth permission is a [restricted Google scope](https://developers.google.com/workspace/gmail/api/auth/scopes). For a shared or public rollout, plan host access controls and check Google's verification requirements first.

## Optional Google OAuth setup

1. Sign in at [Google Cloud Console](https://console.cloud.google.com/). Select the Google Cloud project you already created for Hippo Swim, or create one called **Hippo Swim Email Dashboard**.
2. In that project, go to **APIs & Services → Library**, search for **Gmail API**, open it, and click **Enable**.
3. Open **Google Auth Platform**. If it shows **Get started**, enter an app name and your own email for the user support and developer contact fields. For personal Gmail or accounts outside your Workspace organization, choose **External**.
4. Under **Audience**, keep the publishing status on **Testing** for your initial test. In **Test users**, add the exact address of your personal Gmail. Add each Hippo Swim Gmail address here before connecting it later.
5. Under **Data Access**, add the Gmail scope `https://www.googleapis.com/auth/gmail.modify`. Look for it under Gmail API, or paste the URL under the option to manually add scopes.
6. Under **Clients**, click **Create client** and choose **Web application**. Under **Authorized redirect URIs**, click **Add URI** and paste this exact value:

   ```text
   http://localhost:3000/oauth/callback
   ```

   If your project already has a Web application client with this exact redirect, reuse it. Copy the **Client ID** and **Client Secret** when Google shows them. If you already have the downloaded Google credentials JSON, these are the `client_id` and `client_secret` values in its `web` section. Keep the secret on your computer.

After creating the OAuth credentials, copy `.env.example` to `.env` in the app folder. Fill in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and restart. Open **Manage Accounts** and choose **Connect with Google**.

Official documentation [App passwords](https://support.google.com/accounts/answer/185833) · [Google OAuth setup](https://developers.google.com/workspace/guides/configure-oauth-consent) · [Web application credentials](https://developers.google.com/workspace/guides/create-credentials) · [Token expiration](https://developers.google.com/identity/protocols/oauth2#expiration).
