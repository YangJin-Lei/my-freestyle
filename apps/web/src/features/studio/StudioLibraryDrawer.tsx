import { assetUrl } from "../../api";
import { useI18n } from "../../lib/i18n";
import { countDerivedPoses, type StudioLookRecord } from "../../lib/studioStore";

export interface StudioLibraryDrawerProps {
  readonly open: boolean;
  readonly looks: readonly StudioLookRecord[];
  readonly onClose: () => void;
  readonly onRestoreLook: (look: StudioLookRecord) => void;
  readonly onDeleteLook: (id: string) => void;
}

export function StudioLibraryDrawer(props: StudioLibraryDrawerProps) {
  const { t } = useI18n();
  return (
    <section
      className={
        props.open
          ? "studio-glass studio-library-drawer open"
          : "studio-glass studio-library-drawer"
      }
      aria-label={t("studio.library.ariaLabel")}
      aria-hidden={!props.open}
    >
      <div className="studio-panel-header">
        <h3 className="studio-panel-title">
          {t("studio.library.title", { count: props.looks.length })}
        </h3>
        <button type="button" className="studio-btn" onClick={props.onClose}>
          {t("studio.library.closeDrawer")}
        </button>
      </div>

      {props.looks.length === 0 ? (
        <div className="studio-acc-body" style={{ paddingTop: 12 }}>
          {t("studio.library.emptyHint")}
        </div>
      ) : (
        <div className="studio-library-row">
          {props.looks.map((look) => {
            const poseCount = countDerivedPoses(look);
            return (
              <div key={look.id} className="studio-look-card">
                <button
                  type="button"
                  className="studio-look-card-btn"
                  onClick={() => props.onRestoreLook(look)}
                >
                  <div className="studio-look-thumb">
                    <img src={assetUrl(look.anchorResultAssetId)} alt={look.title} />
                    {poseCount > 0 && (
                      <span className="studio-look-pose-count">
                        {t("studio.library.poseCountBadge", { count: poseCount })}
                      </span>
                    )}
                  </div>
                  <span className="studio-look-title">{look.title}</span>
                </button>
                <button
                  type="button"
                  className="studio-look-del"
                  onClick={() => props.onDeleteLook(look.id)}
                >
                  {t("studio.library.deleteBtn")}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
