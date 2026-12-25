# Contributing to IAMCEO

Thank you for helping improve IAMCEO. A Korean version follows the English one.

## License of contributions

- **License.** IAMCEO is source-available under the [IAMCEO License](LICENSE): the Sustainable Use License 1.0 plus IAMCEO Additional Permissions. It is not OSI open source.
- **Inbound terms.** By submitting a contribution, you agree that it is licensed under the same license as the project ("inbound = outbound").
- **Ownership.** You keep the copyright in your contribution. We do not ask you to assign it.

## Developer Certificate of Origin

- **Sign-off.** Sign off every commit (`git commit -s`). This certifies the [Developer Certificate of Origin 1.1](https://developercertificate.org/): you have the right to submit the work under the project license.
- **Scope.** The sign-off does not grant the maintainer any extra rights beyond that license.

## Future relicensing and commercial permission

- **What the maintainer can grant today.** The maintainer can grant separate commercial permission, or change the license of future versions, only for code the maintainer owns.
- **Contributions from others.** Once other people's contributions are included, doing that for the whole codebase may require their permission.
- **A possible CLA.** If this becomes necessary, the project may introduce a Contributor License Agreement for new contributions. A draft is in [docs/legal/CLA-draft.md](docs/legal/CLA-draft.md); it is not active.
- **How a CLA would apply.** A CLA would apply only to contributions made after it is introduced, and only with each contributor's explicit agreement. It will never be applied retroactively.

## Practical notes

- **Clients.** IAMCEO's clients are the native Mac and iPhone apps; the web client was removed on 2026-11-10. Do not break the HTTP, WebSocket and MCP bridge contracts that released apps rely on.
- **Repository rules.** Follow the project's existing rules in the repository documentation. Tests use temporary homes and never a live server.
- **Third-party code.** Keep its original license and notices. Add it to [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- **Security problems.** Do not open a public issue or pull request for a vulnerability. Report it privately as described in [SECURITY.md](SECURITY.md).
- **Changelog.** Add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) when a change matters to users.
- **Screens and checks.** Design rules for the apps are in [docs/DESIGN.md](docs/DESIGN.md), and how to see a change work on an isolated test server is in [.claude/skills/verify/SKILL.md](.claude/skills/verify/SKILL.md) (both in Korean).
- **Releases.** The steps for publishing the Mac and iPhone apps, and where the version number lives, are in [docs/releasing.md](docs/releasing.md) (Korean).

---

# 기여 안내 (한국어)

- **라이선스:** IAMCEO는 [IAMCEO 라이선스](LICENSE)를 따르는 소스 공개형 소프트웨어입니다. Sustainable Use License 1.0에 IAMCEO 추가 허락을 더한 것이며, OSI 오픈소스는 아닙니다. 쉬운 설명은 [docs/LICENSING.ko.md](docs/LICENSING.ko.md)에 있습니다.
- **기여의 조건:** 기여하시면 그 기여는 프로젝트와 같은 라이선스로 제공됩니다. 저작권은 기여자에게 그대로 남고, 양도를 요구하지 않습니다.
- **서명:** 커밋마다 `git commit -s`로 서명해 주세요(DCO 1.1). 서명은 "이 내용을 프로젝트 라이선스로 낼 권리가 있다"는 확인일 뿐, 관리자에게 그 이상의 권리를 주지 않습니다.
- **앞으로의 재라이선스:** 관리자가 별도 상업 허락을 주거나 전체 라이선스를 바꿀 수 있는 범위는 관리자가 저작권을 가진 코드입니다. 다른 사람의 기여가 섞이면 그분들의 동의가 필요할 수 있습니다.
- **CLA:** 그런 경우를 대비해 CLA를 도입할 수 있습니다. 초안은 [docs/legal/CLA-draft.md](docs/legal/CLA-draft.md)에 있고, 아직 적용하지 않습니다. 도입하더라도 이후의 새 기여에만, 기여자의 명시적 동의로만 적용하며 소급하지 않습니다.
- **클라이언트:** Mac·iPhone 네이티브 앱과 배포된 앱의 HTTP/WebSocket·MCP 계약을 유지합니다. 웹 버전은 2026-11-10 제거했습니다.
- **외부 코드:** 원래 라이선스와 고지를 유지하고 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)에 추가해 주세요.
- **보안 문제:** 취약점은 공개 이슈나 PR로 올리지 말고 [SECURITY.md](SECURITY.md)의 방법으로 비공개 신고해 주세요.
- **변경 기록:** 사용자에게 의미 있는 변화는 [CHANGELOG.md](CHANGELOG.md)의 '아직 내지 않은 것'에 한 줄 더해 주세요.
- **화면과 확인:** 앱 화면의 기준은 [docs/DESIGN.md](docs/DESIGN.md)에, 고친 것을 격리된 시험 서버에서 확인하는 순서는 [.claude/skills/verify/SKILL.md](.claude/skills/verify/SKILL.md)에 있습니다.
- **릴리스:** Mac·iPhone 앱을 내보내는 순서와 버전 숫자를 바꾸는 곳은 [docs/releasing.md](docs/releasing.md)에 있습니다.
