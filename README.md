# opencode-brave-usage

![Brave credits widget in OpenCode](https://raw.githubusercontent.com/zhanmu-tw/opencode-brave-usage/main/docs/brave-credits.png)

Install the Brave usage plugin in OpenCode:

```sh
opencode plugin add opencode-brave-usage@latest
```

Set `BRAVE_ADMIN_KEY` to your Brave admin key in the OpenCode server environment, then restart OpenCode.

Or add it to `opencode.json` directly:

```json
{
  "plugins": [
    {
      "package": "opencode-brave-usage@latest",
      "options": {
        "adminKey": "bsk_admin_live_REPLACE_ME",
        "monthlyCap": 1000,
        "freeAllowanceUsd": 5
      }
    }
  ]
}
```
